"use client";

export type StoredBoardFile = {
  id: string;
  boardId: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
  hashAlgorithm: "sha256-chunk-manifest-v1";
  chunkSize: number;
  chunkHashes: string[];
  storedAt: number;
};

type Writable = {
  write(data: BufferSource): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
};
type FileHandle = {
  kind: "file";
  createWritable(options?: { keepExistingData?: boolean }): Promise<Writable>;
  getFile(): Promise<File>;
};
type DirectoryHandle = {
  kind: "directory";
  getDirectoryHandle(name: string, options: { create: boolean }): Promise<DirectoryHandle>;
  getFileHandle(name: string, options: { create: boolean }): Promise<FileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterable<[string, FileHandle | DirectoryHandle]>;
};
const CHUNK_SIZE = 1024 * 1024;
const BOARD_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_BOARD_VERSION = 1_000_000_000_000;

async function getBoardDirectory(boardId: string): Promise<DirectoryHandle> {
  if (!BOARD_ID_PATTERN.test(boardId)) throw new Error("Invalid board identifier.");
  const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<unknown> };
  if (!storage.getDirectory) throw new Error("Persistent browser storage (OPFS) is not supported in this browser.");
  const root = await storage.getDirectory() as unknown as DirectoryHandle;
  return root.getDirectoryHandle(`blitz-share-board-${boardId}`, { create: true });
}
async function sha256(bytes: BufferSource) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function readMetadata(directory: DirectoryHandle, fileId: string, expectedBoardId: string): Promise<StoredBoardFile> {
  if (!UUID_PATTERN.test(fileId)) throw new Error("Invalid file identifier.");
  const handle = await directory.getFileHandle(`${fileId}.json`, { create: false });
  const file = await handle.getFile();
  if (file.size > 1024 * 1024) throw new Error("Stored file metadata is invalid.");
  const value: unknown = JSON.parse(await file.text());
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Stored file metadata is invalid.");
  const record = value as Partial<StoredBoardFile>;
  if (record.id !== fileId || record.boardId !== expectedBoardId ||
      typeof record.name !== "string" || record.name.length < 1 || record.name.length > 255 ||
      !Number.isSafeInteger(record.size) || (record.size ?? -1) < 0 ||
      typeof record.mimeType !== "string" || record.mimeType.length > 127 ||
      typeof record.sha256 !== "string" || !HASH_PATTERN.test(record.sha256) ||
      record.hashAlgorithm !== "sha256-chunk-manifest-v1" ||
      record.chunkSize !== CHUNK_SIZE || !Array.isArray(record.chunkHashes) ||
      record.chunkHashes.some((hash) => typeof hash !== "string" || !HASH_PATTERN.test(hash))) {
    throw new Error("Stored file metadata failed validation.");
  }
  return record as StoredBoardFile;
}

export async function prepareBoardFile(boardId: string, file: File, fileId = crypto.randomUUID()): Promise<StoredBoardFile> {
  if (!(file instanceof File)) throw new Error("Choose a valid file.");
  if (!BOARD_ID_PATTERN.test(boardId) || !UUID_PATTERN.test(fileId)) throw new Error("Invalid shared file identity.");
  if (!file.name || file.name.length > 255) throw new Error("File name must be between 1 and 255 characters.");
  const estimate = await navigator.storage.estimate();
  if (typeof estimate.quota === "number" && typeof estimate.usage === "number" &&
      file.size > Math.max(0, estimate.quota - estimate.usage)) {
    throw new Error("Not enough browser storage is available to keep this file on your device.");
  }
  const chunkHashes: string[] = [];
  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
    const chunk = await file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size)).arrayBuffer();
    chunkHashes.push(await sha256(chunk));
  }
  const manifest = JSON.stringify({ size: file.size, chunkSize: CHUNK_SIZE, chunkHashes });
  return {
    id: fileId, boardId, name: file.name, size: file.size,
    mimeType: file.type || "application/octet-stream",
    sha256: await sha256(new TextEncoder().encode(manifest)),
    hashAlgorithm: "sha256-chunk-manifest-v1",
    chunkSize: CHUNK_SIZE, chunkHashes, storedAt: Date.now()
  };
}

export async function storeBoardFile(boardId: string, file: File, fileId = crypto.randomUUID(), prepared?: StoredBoardFile): Promise<StoredBoardFile> {
  if (!(file instanceof File)) throw new Error("Choose a valid file.");
  if (!UUID_PATTERN.test(fileId)) throw new Error("Invalid shared file identifier.");
  if (!file.name || file.name.length > 255) throw new Error("File name must be between 1 and 255 characters.");
  const estimate = await navigator.storage.estimate();
  if (typeof estimate.quota === "number" && typeof estimate.usage === "number" &&
      file.size > Math.max(0, estimate.quota - estimate.usage)) {
    throw new Error("Not enough browser storage is available to keep this file on your device.");
  }
  if (navigator.storage.persist) await navigator.storage.persist().catch(() => false);
  const directory = await getBoardDirectory(boardId);
  for (const suffix of [".json", ".data"]) {
    try {
      await directory.getFileHandle(`${fileId}${suffix}`, { create: false });
      throw new Error("This board file already has local data. Refusing to overwrite it.");
    } catch (error) {
      if (error instanceof Error && error.message === "This board file already has local data. Refusing to overwrite it.") throw error;
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    }
  }
  const id = fileId;
  if (prepared && (prepared.id !== id || prepared.boardId !== boardId || prepared.name !== file.name ||
      prepared.size !== file.size || prepared.mimeType !== (file.type || "application/octet-stream") ||
      prepared.hashAlgorithm !== "sha256-chunk-manifest-v1" || prepared.chunkSize !== CHUNK_SIZE ||
      prepared.chunkHashes.length !== Math.ceil(file.size / CHUNK_SIZE) ||
      prepared.chunkHashes.some((hash) => !HASH_PATTERN.test(hash)) || !HASH_PATTERN.test(prepared.sha256))) {
    throw new Error("Prepared file metadata does not match the selected source file.");
  }
  if (prepared) {
    const preparedManifest = JSON.stringify({ size: file.size, chunkSize: CHUNK_SIZE, chunkHashes: prepared.chunkHashes });
    if (await sha256(new TextEncoder().encode(preparedManifest)) !== prepared.sha256) {
      throw new Error("Prepared file manifest failed integrity verification.");
    }
  }
  const dataHandle = await directory.getFileHandle(`${id}.data`, { create: true });
  const writer = await dataHandle.createWritable();
  const chunkHashes: string[] = prepared ? [...prepared.chunkHashes] : [];
  try {
    for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
      const chunk = await file.slice(offset, Math.min(offset + CHUNK_SIZE, file.size)).arrayBuffer();
      if (!prepared) chunkHashes.push(await sha256(chunk));
      await writer.write(chunk);
    }
    await writer.close();
  } catch (error) {
    await writer.abort().catch(() => undefined);
    await directory.removeEntry(`${id}.data`).catch(() => undefined);
    throw error;
  }
  const manifest = JSON.stringify({ size: file.size, chunkSize: CHUNK_SIZE, chunkHashes });
  const record: StoredBoardFile = prepared
    ? { ...prepared, storedAt: Date.now() }
    : {
        id, boardId, name: file.name, size: file.size,
        mimeType: file.type || "application/octet-stream",
        sha256: await sha256(new TextEncoder().encode(manifest)),
        hashAlgorithm: "sha256-chunk-manifest-v1",
        chunkSize: CHUNK_SIZE, chunkHashes, storedAt: Date.now()
      };
  const metadataHandle = await directory.getFileHandle(`${id}.json`, { create: true });
  const metadataWriter = await metadataHandle.createWritable();
  await metadataWriter.write(new TextEncoder().encode(JSON.stringify(record)));
  await metadataWriter.close();
  return record;
}


async function removeBoardFileArtifacts(boardId: string, fileId: string) {
  const directory = await getBoardDirectory(boardId);
  await directory.removeEntry(`${fileId}.data`).catch(() => undefined);
  await directory.removeEntry(`${fileId}.json`).catch(() => undefined);
}

function isRepairableStoredFileError(error: unknown) {
  if (error instanceof DOMException && error.name === "NotFoundError") return true;
  if (!(error instanceof Error)) return false;
  return error instanceof SyntaxError ||
    error.message === "Stored file metadata is invalid." ||
    error.message === "Stored file metadata failed validation." ||
    error.message === "Stored file size does not match its manifest." ||
    error.message === "Stored file manifest failed integrity verification." ||
    error.message === "Stored file failed integrity verification.";
}

export async function storeReceivedBoardFile(
  boardId: string,
  received: { name: string; mimeType: string; storageName: string; checkpointName: string; boardFileId?: string; handle: { getFile(): Promise<File> } },
  expectedSha256: string
): Promise<{ record: StoredBoardFile; file: File }> {
  if (!received.boardFileId || !UUID_PATTERN.test(received.boardFileId) || !HASH_PATTERN.test(expectedSha256)) {
    throw new Error("The incoming board file is missing its verified identity.");
  }
  const fileId = received.boardFileId;
  let existingRecord: StoredBoardFile | null = null;
  try {
    const directory = await getBoardDirectory(boardId);
    existingRecord = await readMetadata(directory, fileId, boardId);
  } catch (error) {
    if (!isRepairableStoredFileError(error)) throw error;
    await removeBoardFileArtifacts(boardId, fileId);
  }

  let stored: StoredBoardFile | null = null;
  if (existingRecord) {
    if (existingRecord.sha256 !== expectedSha256.toLowerCase()) {
      throw new Error("The existing local copy does not match the board's published content manifest.");
    }
    try {
      stored = (await getStoredBoardFile(boardId, fileId)).record;
    } catch (error) {
      if (!isRepairableStoredFileError(error)) throw error;
      await removeBoardFileArtifacts(boardId, fileId);
      existingRecord = null;
    }
  }

  if (!stored) {
    const source = await received.handle.getFile();
    const normalized = new File([source], received.name, { type: received.mimeType });
    stored = await storeBoardFile(boardId, normalized, fileId);
    if (stored.sha256 !== expectedSha256.toLowerCase()) {
      await removeBoardFileArtifacts(boardId, stored.id);
      throw new Error("The received file does not match the board's published content manifest.");
    }
  }

  const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<unknown> };
  if (storage.getDirectory) {
    const root = await storage.getDirectory() as unknown as DirectoryHandle;
    await root.removeEntry(received.storageName).catch(() => undefined);
    await root.removeEntry(received.checkpointName).catch(() => undefined);
  }
  if (!stored) throw new Error("The received board file could not be stored.");
  // Return a File backed by the final shared-board entry, not the temporary
  // transfer entry that was removed above. File objects from a removed OPFS
  // entry can become unreadable in Chromium before the browser download starts.
  const boardDirectory = await getBoardDirectory(boardId);
  const savedHandle = await boardDirectory.getFileHandle(`${fileId}.data`, { create: false });
  const savedData = await savedHandle.getFile();
  return {
    record: stored,
    file: new File([savedData], stored.name, { type: stored.mimeType, lastModified: stored.storedAt })
  };
}

export async function getStoredBoardFile(boardId: string, fileId: string): Promise<{ record: StoredBoardFile; file: File }> {
  const directory = await getBoardDirectory(boardId);
  const record = await readMetadata(directory, fileId, boardId);
  const handle = await directory.getFileHandle(`${fileId}.data`, { create: false });
  const stored = await handle.getFile();
  if (stored.size !== record.size) throw new Error("Stored file size does not match its manifest.");
  const manifest = JSON.stringify({ size: record.size, chunkSize: record.chunkSize, chunkHashes: record.chunkHashes });
  if (await sha256(new TextEncoder().encode(manifest)) !== record.sha256) {
    throw new Error("Stored file manifest failed integrity verification.");
  }
  for (let index = 0; index < record.chunkHashes.length; index += 1) {
    const start = index * record.chunkSize;
    const bytes = await stored.slice(start, Math.min(start + record.chunkSize, record.size)).arrayBuffer();
    if (await sha256(bytes) !== record.chunkHashes[index]) throw new Error("Stored file failed integrity verification.");
  }
  return { record, file: new File([stored], record.name, { type: record.mimeType, lastModified: record.storedAt }) };
}

export async function readStoredBoardChunk(boardId: string, fileId: string, chunkIndex: number): Promise<ArrayBuffer> {
  const directory = await getBoardDirectory(boardId);
  const record = await readMetadata(directory, fileId, boardId);
  if (!Number.isSafeInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= record.chunkHashes.length) {
    throw new Error("Requested file chunk is outside the manifest.");
  }
  const handle = await directory.getFileHandle(`${fileId}.data`, { create: false });
  const file = await handle.getFile();
  const start = chunkIndex * record.chunkSize;
  const bytes = await file.slice(start, Math.min(start + record.chunkSize, record.size)).arrayBuffer();
  if (await sha256(bytes) !== record.chunkHashes[chunkIndex]) throw new Error("Stored file chunk failed integrity verification.");
  return bytes;
}

export async function deleteStoredBoardFile(boardId: string, fileId: string) {
  const directory = await getBoardDirectory(boardId);
  await readMetadata(directory, fileId, boardId);
  await directory.removeEntry(`${fileId}.data`);
  await directory.removeEntry(`${fileId}.json`);
}

export async function listStoredBoardFiles(boardId: string): Promise<StoredBoardFile[]> {
  const directory = await getBoardDirectory(boardId);
  const records: StoredBoardFile[] = [];
  for await (const [name, handle] of directory.entries()) {
    if (!name.endsWith(".json") || handle.kind !== "file") continue;
    const fileId = name.slice(0, -5);
    try {
      const record = await readMetadata(directory, fileId, boardId);
      const dataHandle = await directory.getFileHandle(`${fileId}.data`, { create: false });
      const data = await dataHandle.getFile();
      if (data.size !== record.size) continue;
      const manifest = JSON.stringify({ size: record.size, chunkSize: record.chunkSize, chunkHashes: record.chunkHashes });
      if (await sha256(new TextEncoder().encode(manifest)) !== record.sha256) continue;
      let verified = true;
      for (let index = 0; index < record.chunkHashes.length; index += 1) {
        const start = index * record.chunkSize;
        const bytes = await data.slice(start, Math.min(start + record.chunkSize, record.size)).arrayBuffer();
        if (await sha256(bytes) !== record.chunkHashes[index]) { verified = false; break; }
      }
      if (verified) records.push(record);
    } catch {
      // Ignore malformed metadata and orphaned entries; never advertise unverified local files.
    }
  }
  return records.sort((a, b) => b.storedAt - a.storedAt);
}


export type StoredBoardTombstone = {
  fileId: string;
  version: number;
  deletedAt: number;
  deletedBy: string;
};

type PersistedTombstone = StoredBoardTombstone & { key: string; boardId: string };
const BOARD_STATE_DB = "blitz-share-board-state";
const BOARD_STATE_VERSION = 2;

function openBoardStateDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(BOARD_STATE_DB, BOARD_STATE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("tombstones")) {
        database.createObjectStore("tombstones", { keyPath: "key" });
      }
      if (!database.objectStoreNames.contains("catalogue")) {
        database.createObjectStore("catalogue", { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local board metadata storage."));
    request.onblocked = () => reject(new Error("Local board metadata storage is blocked by another tab."));
  });
}

function isValidTombstone(value: unknown): value is StoredBoardTombstone {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Partial<StoredBoardTombstone>;
  return typeof item.fileId === "string" && UUID_PATTERN.test(item.fileId) &&
    Number.isSafeInteger(item.version) && (item.version ?? 0) > 0 && (item.version ?? MAX_BOARD_VERSION + 1) <= MAX_BOARD_VERSION &&
    Number.isSafeInteger(item.deletedAt) && (item.deletedAt ?? 0) > 0 &&
    typeof item.deletedBy === "string" && UUID_PATTERN.test(item.deletedBy);
}

export async function storeBoardTombstones(boardId: string, tombstones: StoredBoardTombstone[]) {
  if (!BOARD_ID_PATTERN.test(boardId)) throw new Error("Invalid board identifier.");
  const valid = tombstones.filter(isValidTombstone);
  if (valid.length !== tombstones.length) throw new Error("Board deletion history failed validation.");
  if (valid.length === 0) return;
  const database = await openBoardStateDb();
  try {
    const transaction = database.transaction(["tombstones", "catalogue"], "readwrite");
    const store = transaction.objectStore("tombstones");
    const catalogue = transaction.objectStore("catalogue");
    for (const tombstone of valid) {
      const key = `${boardId}:${tombstone.fileId}`;
      catalogue.delete(key);
      const request = store.get(key);
      request.onsuccess = () => {
        const existing = request.result as PersistedTombstone | undefined;
        if (!existing || tombstone.version >= existing.version) {
          store.put({ ...tombstone, boardId, key } satisfies PersistedTombstone);
        }
      };
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not persist board deletion history."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Board deletion history transaction was aborted."));
    });
  } finally {
    database.close();
  }
}

export async function listBoardTombstones(boardId: string): Promise<StoredBoardTombstone[]> {
  if (!BOARD_ID_PATTERN.test(boardId)) throw new Error("Invalid board identifier.");
  const database = await openBoardStateDb();
  try {
    const transaction = database.transaction("tombstones", "readonly");
    const request = transaction.objectStore("tombstones").getAll();
    const values = await new Promise<PersistedTombstone[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as PersistedTombstone[]);
      request.onerror = () => reject(request.error ?? new Error("Could not read board deletion history."));
    });
    return values.filter((item) => item.boardId === boardId && isValidTombstone(item))
      .map(({ fileId, version, deletedAt, deletedBy }) => ({ fileId, version, deletedAt, deletedBy }))
      .sort((a, b) => a.version - b.version);
  } finally {
    database.close();
  }
}


export type StoredBoardCatalogueEntry = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
  createdAt: number;
  createdBy: string;
  version: number;
  replicaPeerIds: string[];
};

type PersistedCatalogueEntry = StoredBoardCatalogueEntry & { key: string; boardId: string };

function isValidCatalogueEntry(value: unknown): value is StoredBoardCatalogueEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Partial<StoredBoardCatalogueEntry>;
  return typeof item.id === "string" && UUID_PATTERN.test(item.id) &&
    typeof item.name === "string" && item.name.length > 0 && item.name.length <= 255 &&
    Number.isSafeInteger(item.size) && (item.size ?? -1) >= 0 &&
    typeof item.mimeType === "string" && item.mimeType.length <= 127 &&
    typeof item.sha256 === "string" && HASH_PATTERN.test(item.sha256) &&
    Number.isSafeInteger(item.createdAt) && (item.createdAt ?? 0) > 0 &&
    typeof item.createdBy === "string" && UUID_PATTERN.test(item.createdBy) &&
    Number.isSafeInteger(item.version) && (item.version ?? 0) > 0 && (item.version ?? MAX_BOARD_VERSION + 1) <= MAX_BOARD_VERSION &&
    Array.isArray(item.replicaPeerIds) &&
    item.replicaPeerIds.every((peerId) => typeof peerId === "string" && UUID_PATTERN.test(peerId));
}

export async function storeBoardCatalogue(boardId: string, entries: StoredBoardCatalogueEntry[]) {
  if (!BOARD_ID_PATTERN.test(boardId)) throw new Error("Invalid board identifier.");
  const valid = entries.filter(isValidCatalogueEntry);
  if (valid.length !== entries.length) throw new Error("Board catalogue metadata failed validation.");
  if (valid.length === 0) return;
  const database = await openBoardStateDb();
  try {
    const transaction = database.transaction(["catalogue", "tombstones"], "readwrite");
    const store = transaction.objectStore("catalogue");
    const tombstones = transaction.objectStore("tombstones");
    for (const entry of valid) {
      const key = `${boardId}:${entry.id}`;
      const deleted = tombstones.get(key);
      deleted.onsuccess = () => {
        if (deleted.result) return;
        const request = store.get(key);
        request.onsuccess = () => {
          const existing = request.result as PersistedCatalogueEntry | undefined;
          if (!existing || entry.version >= existing.version) {
            store.put({ ...entry, boardId, key } satisfies PersistedCatalogueEntry);
          }
        };
      };
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not persist the board catalogue."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Board catalogue transaction was aborted."));
    });
  } finally {
    database.close();
  }
}

export async function listBoardCatalogue(boardId: string): Promise<StoredBoardCatalogueEntry[]> {
  if (!BOARD_ID_PATTERN.test(boardId)) throw new Error("Invalid board identifier.");
  const database = await openBoardStateDb();
  try {
    const transaction = database.transaction("catalogue", "readonly");
    const request = transaction.objectStore("catalogue").getAll();
    const values = await new Promise<PersistedCatalogueEntry[]>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result as PersistedCatalogueEntry[]);
      request.onerror = () => reject(request.error ?? new Error("Could not read the board catalogue."));
    });
    return values.filter((item) => item.boardId === boardId && isValidCatalogueEntry(item))
      .map(({ id, name, size, mimeType, sha256, createdAt, createdBy, version, replicaPeerIds }) =>
        ({ id, name, size, mimeType, sha256, createdAt, createdBy, version, replicaPeerIds }))
      .sort((a, b) => a.version - b.version);
  } finally {
    database.close();
  }
}


export async function clearBoardData(boardId: string) {
  if (!BOARD_ID_PATTERN.test(boardId)) throw new Error("Invalid board identifier.");
  const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<unknown> };
  if (storage.getDirectory) {
    const root = await storage.getDirectory() as unknown as DirectoryHandle;
    await root.removeEntry(`blitz-share-board-${boardId}`, { recursive: true }).catch((error) => {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    });
  }
  const database = await openBoardStateDb();
  try {
    const transaction = database.transaction(["tombstones", "catalogue"], "readwrite");
    for (const storeName of ["tombstones", "catalogue"]) {
      const store = transaction.objectStore(storeName);
      const request = store.getAll();
      request.onsuccess = () => {
        for (const item of request.result as Array<{ boardId?: string; key?: string }>) {
          if (item.boardId === boardId && typeof item.key === "string") store.delete(item.key);
        }
      };
    }
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear expired drop metadata."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Drop cleanup was aborted."));
    });
  } finally {
    database.close();
  }
}
