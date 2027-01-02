import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { WebSocket, WebSocketServer } from "ws";

const BOARD_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PEER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FILE_ID_PATTERN = PEER_ID_PATTERN;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const MAX_PEERS_PER_BOARD = 100;
const MAX_BOARDS = 500;
const MAX_FILES_PER_BOARD = 5_000;
const MAX_TOMBSTONES_PER_BOARD = 10_000;
const MAX_BOARD_VERSION = 1_000_000_000_000;
const MAX_FILE_SIZE = Number.MAX_SAFE_INTEGER;
const MAX_MESSAGE_BYTES = 64 * 1024;
const MAX_SIGNAL_BYTES = 48 * 1024;
const PEER_TTL_MS = 75_000;
const BOARD_TTL_MS = 24 * 60 * 60 * 1000;
const DROP_IDLE_TTL_MS = Number(process.env.DROP_IDLE_TTL_MS ?? 10 * 60 * 1000);
const CLEANUP_INTERVAL_MS = Number(process.env.BOARD_CLEANUP_INTERVAL_MS ?? 15_000);
const DROP_EPOCH = randomUUID();

type FileRecord = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
  createdAt: number;
  createdBy: string;
  version: number;
  replicas: Set<string>;
  uploading: boolean;
};

type Tombstone = { fileId: string; version: number; deletedAt: number; deletedBy: string };
type BoardPeer = {
  id: string;
  name: string;
  socket: WebSocket;
  joinedAt: number;
  lastSeenAt: number;
  storageBytes: number;
};
type Board = {
  id: string;
  tokenHash: string;
  peers: Map<string, BoardPeer>;
  files: Map<string, FileRecord>;
  tombstones: Map<string, Tombstone>;
  version: number;
  touchedAt: number;
  dropMode: boolean;
  lastActivityAt: number;
  generation: number;
  notepad: string;
  notepadRevision: number;
  activeUploaderPeerId: string | null;
  uploadQueue: string[];
};
type BoardClient = { boardId: string; peerId: string };

const boards = new Map<string, Board>();
const clients = new WeakMap<WebSocket, BoardClient>();

function hasOnlyKeys(value: Record<string, unknown>, allowed: string[]) {
  return Object.keys(value).every((key) => allowed.includes(key));
}
function dropCredentials(request: IncomingMessage) {
  const forwarded = request.headers["x-forwarded-for"];
  const raw = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : request.socket.remoteAddress ?? "";
  const ip = raw.startsWith("::ffff:") ? raw.slice(7) : raw;
  const ipType = isIP(ip);
  if (!ipType) throw new Error("Could not determine the public network address.");
  let networkKey = ip;
  if (ipType === 6) {
    const halves = ip.split("::");
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves[1] ? halves[1].split(":") : [];
    const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
    networkKey = groups.slice(0, 4).map((group) => group.padStart(4, "0")).join(":");
  }
  return {
    boardId: createHash("sha256").update(`blitz-share-drop-board:${networkKey}`).digest("base64url"),
    boardToken: createHash("sha256").update(`blitz-share-drop-token:${networkKey}`).digest("base64url")
  };
}
function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
function send(socket: WebSocket, message: Record<string, unknown>) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}
function broadcast(board: Board, message: Record<string, unknown>, exceptPeerId?: string) {
  for (const peer of board.peers.values()) {
    if (peer.id !== exceptPeerId) send(peer.socket, message);
  }
}
function fail(socket: WebSocket, message: string, code = 1008) {
  if (socket.readyState === WebSocket.OPEN) socket.close(code, message.slice(0, 120));
}
function isValidSignalPayload(type: "offer" | "answer" | "ice", payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const value = payload as Record<string, unknown>;
  if (type === "offer" || type === "answer") {
    return hasOnlyKeys(value, ["type", "sdp"]) && value.type === type &&
      typeof value.sdp === "string" && value.sdp.length > 0 && value.sdp.length <= 40 * 1024;
  }
  if (!hasOnlyKeys(value, ["candidate", "sdpMid", "sdpMLineIndex", "usernameFragment"]) ||
      typeof value.candidate !== "string" || value.candidate.length > 4_096) return false;
  if (value.sdpMid !== undefined && value.sdpMid !== null &&
      (typeof value.sdpMid !== "string" || value.sdpMid.length > 256)) return false;
  if (value.sdpMLineIndex !== undefined && value.sdpMLineIndex !== null &&
      (!Number.isInteger(value.sdpMLineIndex) || (value.sdpMLineIndex as number) < 0 || (value.sdpMLineIndex as number) > 65_535)) return false;
  if (value.usernameFragment !== undefined && value.usernameFragment !== null &&
      (typeof value.usernameFragment !== "string" || value.usernameFragment.length > 256)) return false;
  return true;
}

function publicPeer(peer: BoardPeer) {
  return { id: peer.id, name: peer.name, joinedAt: peer.joinedAt, storageBytes: peer.storageBytes };
}
function grantNextUploader(board: Board) {
  if (board.activeUploaderPeerId) return;
  while (board.uploadQueue.length) {
    const nextId = board.uploadQueue.shift()!;
    const next = board.peers.get(nextId);
    if (!next) continue;
    board.activeUploaderPeerId = nextId;
    send(next.socket, { type: "upload-lock-granted" });
    break;
  }
  broadcast(board, { type: "upload-lock-state", activePeerId: board.activeUploaderPeerId, queue: [...board.uploadQueue] });
}

function publicFile(file: FileRecord) {
  return {
    id: file.id, name: file.name, size: file.size, mimeType: file.mimeType,
    sha256: file.sha256, createdAt: file.createdAt, createdBy: file.createdBy,
    version: file.version, replicaPeerIds: [...file.replicas], uploading: file.uploading
  };
}

export function attachBoardSignaling(server: WebSocketServer) {
  server.on("connection", (socket: WebSocket, request: IncomingMessage) => {
    let joined = false;
    let messageCount = 0;
    let windowStarted = Date.now();
    const joinTimeout = setTimeout(() => fail(socket, "Board join timeout"), 15_000);

    const cleanup = () => {
      clearTimeout(joinTimeout);
      const client = clients.get(socket);
      if (!client) return;
      clients.delete(socket);
      const board = boards.get(client.boardId);
      if (!board) return;
      const peer = board.peers.get(client.peerId);
      if (peer?.socket === socket) {
        board.peers.delete(client.peerId);
        for (const [fileId, file] of board.files) {
          file.replicas.delete(client.peerId);
          if (file.uploading && file.createdBy === client.peerId) board.files.delete(fileId);
        }
        board.uploadQueue = board.uploadQueue.filter((id) => id !== client.peerId);
        if (board.activeUploaderPeerId === client.peerId) board.activeUploaderPeerId = null;
        grantNextUploader(board);
        board.touchedAt = Date.now();
        if (board.dropMode && board.peers.size === 0) {
          // Start the retention window only after the final connected device leaves.
          board.lastActivityAt = Date.now();
        }
        broadcast(board, { type: "peer-left", peerId: client.peerId });
        broadcast(board, { type: "catalogue-snapshot", files: [...board.files.values()].map(publicFile) });
      }
    };

    socket.on("message", (raw, isBinary) => {
      const now = Date.now();
      if (now - windowStarted >= 10_000) { windowStarted = now; messageCount = 0; }
      messageCount += 1;
      const rawBytes = Array.isArray(raw) ? raw.reduce((total, part) => total + part.byteLength, 0) : raw.byteLength;
      if (messageCount > 240 || isBinary || rawBytes > MAX_MESSAGE_BYTES) {
        fail(socket, "Rate or message policy exceeded", 1008);
        return;
      }

      let data: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(raw.toString());
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid object");
        data = parsed as Record<string, unknown>;
      } catch {
        fail(socket, "Invalid JSON", 1007);
        return;
      }

      if (data.type === "join-drop") {
        if (joined || !hasOnlyKeys(data, ["type", "peerId", "storageBytes"])) { fail(socket, "Invalid anonymous drop join"); return; }
        const peerId = data.peerId;
        const storageBytes = data.storageBytes;
        if (typeof peerId !== "string" || !PEER_ID_PATTERN.test(peerId) ||
            typeof storageBytes !== "number" || !Number.isSafeInteger(storageBytes) || storageBytes < 0) {
          fail(socket, "Invalid anonymous drop join"); return;
        }
        let credentials: { boardId: string; boardToken: string };
        try { credentials = dropCredentials(request); }
        catch { fail(socket, "Could not identify this network"); return; }
        data = { type: "join-board", ...credentials, peerId, name: "Device", storageBytes, dropMode: true };
      }

      if (data.type === "join-board") {
        if (joined) { fail(socket, "Already joined a board"); return; }
        const boardId = data.boardId;
        const boardToken = data.boardToken;
        const peerId = data.peerId;
        const name = data.name;
        const storageBytes = data.storageBytes;
        if (!hasOnlyKeys(data, ["type", "boardId", "boardToken", "peerId", "name", "storageBytes", "dropMode"]) ||
            (data.dropMode !== undefined && typeof data.dropMode !== "boolean") ||
            typeof boardId !== "string" || !BOARD_ID_PATTERN.test(boardId) ||
            typeof boardToken !== "string" || !TOKEN_PATTERN.test(boardToken) ||
            typeof peerId !== "string" || !PEER_ID_PATTERN.test(peerId) ||
            typeof name !== "string" || !name.trim() || name.length > 48 ||
            typeof storageBytes !== "number" || !Number.isSafeInteger(storageBytes) || storageBytes < 0) {
          fail(socket, "Invalid board join payload");
          return;
        }

        let board = boards.get(boardId);
        const digest = tokenHash(boardToken);
        if (!board) {
          if (boards.size >= MAX_BOARDS) { fail(socket, "Board service is busy", 1013); return; }
          board = {
            id: boardId, tokenHash: digest, peers: new Map(), files: new Map(),
            tombstones: new Map(), version: 0, touchedAt: now,
            dropMode: data.dropMode === true, lastActivityAt: now, generation: 0,
            notepad: "", notepadRevision: 0, activeUploaderPeerId: null, uploadQueue: []
          };
          boards.set(boardId, board);
        } else if (board.tokenHash !== digest) {
          fail(socket, "Invalid board invitation");
          return;
        }
        // A page refresh or mobile file picker can leave the previous TCP
        // socket alive briefly. The persistent peer ID represents the same
        // browser device, so atomically replace its old socket instead of
        // rejecting the new session and forcing several client retries.
        const previousPeer = board.peers.get(peerId);
        if (!previousPeer && board.peers.size >= MAX_PEERS_PER_BOARD) {
          fail(socket, "Board participant limit reached", 1013);
          return;
        }
        if (previousPeer && previousPeer.socket !== socket) {
          previousPeer.socket.close(4001, "Replaced by a newer connection");
        }

        const peer: BoardPeer = {
          id: peerId, name: name.trim(), socket, joinedAt: now, lastSeenAt: now, storageBytes
        };
        if (board.dropMode && board.peers.size === 0 && (board.files.size > 0 || board.notepad.length > 0) && now - board.lastActivityAt >= DROP_IDLE_TTL_MS) {
          board.files.clear();
          board.tombstones.clear();
          board.notepad = "";
          board.notepadRevision += 1;
          board.version += 1;
          board.generation += 1;
        }
        if (board.dropMode) board.lastActivityAt = now;
        board.peers.set(peerId, peer);
        board.touchedAt = now;
        clients.set(socket, { boardId, peerId });
        joined = true;
        clearTimeout(joinTimeout);
        send(socket, {
          type: "board-joined",
          peerId,
          peers: [...board.peers.values()].filter((item) => item.id !== peerId).map(publicPeer),
          files: [...board.files.values()].map(publicFile),
          tombstones: [...board.tombstones.values()],
          version: board.version,
          dropMode: board.dropMode,
          generation: board.generation,
          notepad: board.notepad,
          notepadRevision: board.notepadRevision,
          uploadLock: { activePeerId: board.activeUploaderPeerId, queue: [...board.uploadQueue] },
          dropEpoch: DROP_EPOCH
        });
        broadcast(board, { type: "peer-joined", peer: publicPeer(peer) }, peerId);
        return;
      }

      const client = clients.get(socket);
      if (!client) { fail(socket, "Join a board first"); return; }
      const board = boards.get(client.boardId);
      const peer = board?.peers.get(client.peerId);
      if (!board || !peer || peer.socket !== socket) { fail(socket, "Board membership expired"); return; }
      peer.lastSeenAt = now;
      board.touchedAt = now;

      if (data.type === "heartbeat") {
        if (!hasOnlyKeys(data, ["type", "storageBytes"])) { fail(socket, "Invalid heartbeat payload"); return; }
        if (typeof data.storageBytes === "number" && Number.isSafeInteger(data.storageBytes) && data.storageBytes >= 0) {
          peer.storageBytes = data.storageBytes;
        }
        send(socket, { type: "heartbeat-ack", serverTime: now });
        return;
      }

      if (data.type === "activity") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type"])) { fail(socket, "Invalid activity message"); return; }
        board.lastActivityAt = now;
        send(socket, { type: "activity-ack", serverTime: now });
        return;
      }
      if (data.type !== "heartbeat") board.lastActivityAt = now;

      if (data.type === "restore-tombstones") {
        if (!hasOnlyKeys(data, ["type", "tombstones"]) ||
            !Array.isArray(data.tombstones) || data.tombstones.length > 200) {
          fail(socket, "Invalid deletion-history restore payload");
          return;
        }
        const restored: Tombstone[] = [];
        for (const item of data.tombstones) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            fail(socket, "Invalid deletion-history entry");
            return;
          }
          const value = item as Record<string, unknown>;
          if (!hasOnlyKeys(value, ["fileId", "version", "deletedAt", "deletedBy"]) ||
              typeof value.fileId !== "string" || !FILE_ID_PATTERN.test(value.fileId) ||
              typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1 || value.version > MAX_BOARD_VERSION ||
              typeof value.deletedAt !== "number" || !Number.isSafeInteger(value.deletedAt) || value.deletedAt < 1 ||
              typeof value.deletedBy !== "string" || !PEER_ID_PATTERN.test(value.deletedBy)) {
            fail(socket, "Invalid deletion-history entry");
            return;
          }
          const existing = board.tombstones.get(value.fileId);
          if (existing && existing.version >= value.version) continue;
          if (!existing && board.tombstones.size >= MAX_TOMBSTONES_PER_BOARD) {
            fail(socket, "Board deletion history is full", 1013);
            return;
          }
          const version = Math.max(board.version + 1, value.version);
          board.version = version;
          const tombstone: Tombstone = {
            fileId: value.fileId,
            version,
            deletedAt: value.deletedAt,
            deletedBy: value.deletedBy
          };
          board.files.delete(value.fileId);
          board.tombstones.set(value.fileId, tombstone);
          restored.push(tombstone);
        }
        for (const tombstone of restored) broadcast(board, { type: "file-removed", tombstone });
        send(socket, { type: "tombstones-restored", count: restored.length });
        return;
      }

      if (data.type === "restore-catalogue") {
        if (!hasOnlyKeys(data, ["type", "files"]) || !Array.isArray(data.files) || data.files.length > 100) {
          fail(socket, "Invalid catalogue restore payload");
          return;
        }
        let restoredCount = 0;
        for (const item of data.files) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            fail(socket, "Invalid catalogue entry");
            return;
          }
          const value = item as Record<string, unknown>;
          if (!hasOnlyKeys(value, ["id", "name", "size", "mimeType", "sha256", "createdAt", "createdBy", "version"]) ||
              typeof value.id !== "string" || !FILE_ID_PATTERN.test(value.id) ||
              typeof value.name !== "string" || !value.name.trim() || value.name.length > 255 ||
              typeof value.size !== "number" || !Number.isSafeInteger(value.size) || value.size < 0 ||
              typeof value.mimeType !== "string" || value.mimeType.length > 127 ||
              typeof value.sha256 !== "string" || !SHA256_PATTERN.test(value.sha256) ||
              typeof value.createdAt !== "number" || !Number.isSafeInteger(value.createdAt) || value.createdAt < 1 ||
              typeof value.createdBy !== "string" || !PEER_ID_PATTERN.test(value.createdBy) ||
              typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1 || value.version > MAX_BOARD_VERSION) {
            fail(socket, "Invalid catalogue entry");
            return;
          }
          if (board.tombstones.has(value.id)) continue;
          const existing = board.files.get(value.id);
          if (existing) {
            if (existing.sha256 !== value.sha256 || existing.size !== value.size) {
              fail(socket, "Catalogue restore conflicts with an existing file");
              return;
            }
            if (value.version > existing.version) {
              existing.version = Math.max(board.version + 1, value.version);
              board.version = existing.version;
              broadcast(board, { type: "file-updated", file: publicFile(existing) });
              restoredCount += 1;
            }
            continue;
          }
          if (board.files.size >= MAX_FILES_PER_BOARD) {
            fail(socket, "Board catalogue is full", 1013);
            return;
          }
          const version = Math.max(board.version + 1, value.version);
          board.version = version;
          const file: FileRecord = {
            id: value.id,
            name: value.name.trim(),
            size: value.size,
            mimeType: value.mimeType,
            sha256: value.sha256.toLowerCase(),
            createdAt: value.createdAt,
            createdBy: value.createdBy,
            version,
            // Restored catalogue metadata is not proof that any device still has a verified copy.
            // Keep it hidden until a live peer advertises its durable local replica.
            replicas: new Set(), uploading: true
          };
          board.files.set(file.id, file);
          broadcast(board, { type: "file-added", file: publicFile(file) });
          restoredCount += 1;
        }
        send(socket, { type: "catalogue-restored", count: restoredCount });
        return;
      }

      if (data.type === "publish-files") {
        if (!hasOnlyKeys(data, ["type", "files"]) || !Array.isArray(data.files) || data.files.length > 100) {
          fail(socket, "Invalid file catalogue batch");
          return;
        }
        for (const item of data.files) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            fail(socket, "Invalid file metadata");
            return;
          }
          const value = item as Record<string, unknown>;
          if (!hasOnlyKeys(value, ["fileId", "name", "size", "mimeType", "sha256", "uploading"]) ||
              (value.uploading !== undefined && typeof value.uploading !== "boolean") ||
              typeof value.fileId !== "string" || !FILE_ID_PATTERN.test(value.fileId) ||
              typeof value.name !== "string" || !value.name.trim() || value.name.length > 255 ||
              typeof value.size !== "number" || !Number.isSafeInteger(value.size) || value.size < 0 ||
              typeof value.mimeType !== "string" || value.mimeType.length > 127 ||
              typeof value.sha256 !== "string" || !SHA256_PATTERN.test(value.sha256)) {
            fail(socket, "Invalid file metadata");
            return;
          }
          if (board.tombstones.has(value.fileId)) {
            send(socket, { type: "file-rejected", fileId: value.fileId, reason: "deleted" });
            continue;
          }
          const existing = board.files.get(value.fileId);
          if (existing) {
            if (existing.sha256 !== value.sha256 || existing.size !== value.size) {
              fail(socket, "File ID collision or unauthorized update");
              return;
            }
            // A sender-side durable copy is not a receiver acknowledgement.
            // Keep a streamed upload hidden until a different peer confirms
            // that it has stored and verified its own replica.
            existing.replicas.add(peer.id);
            existing.version = ++board.version;
            broadcast(board, { type: "file-updated", file: publicFile(existing) });
            continue;
          }
          if (board.files.size >= MAX_FILES_PER_BOARD) {
            fail(socket, "Board catalogue is full", 1013);
            return;
          }
          const file: FileRecord = {
            id: value.fileId,
            name: value.name.trim(),
            size: value.size,
            mimeType: value.mimeType,
            sha256: value.sha256.toLowerCase(),
            createdAt: now,
            createdBy: peer.id,
            version: ++board.version,
            replicas: new Set([peer.id]), uploading: value.uploading === true
          };
          board.files.set(file.id, file);
          broadcast(board, { type: "file-added", file: publicFile(file) });
        }
        return;
      }

      if (data.type === "publish-file") {
        if (!hasOnlyKeys(data, ["type", "fileId", "name", "size", "mimeType", "sha256"])) { fail(socket, "File payloads are not accepted"); return; }
        const id = data.fileId;
        const name = data.name;
        const size = data.size;
        const mimeType = data.mimeType;
        const sha256 = data.sha256;
        if (typeof id !== "string" || !FILE_ID_PATTERN.test(id) ||
            typeof name !== "string" || !name.trim() || name.length > 255 ||
            typeof size !== "number" || !Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_SIZE ||
            typeof mimeType !== "string" || mimeType.length > 127 ||
            typeof sha256 !== "string" || !SHA256_PATTERN.test(sha256)) {
          fail(socket, "Invalid file metadata");
          return;
        }
        if (board.tombstones.has(id)) { send(socket, { type: "file-rejected", fileId: id, reason: "deleted" }); return; }
        const existing = board.files.get(id);
        if (existing) {
          if (existing.sha256 !== sha256 || existing.size !== size) {
            fail(socket, "File ID collision or unauthorized update");
            return;
          }
          existing.replicas.add(peer.id);
          existing.version = ++board.version;
          broadcast(board, { type: "file-updated", file: publicFile(existing) });
          return;
        }
        if (board.files.size >= MAX_FILES_PER_BOARD) { fail(socket, "Board catalogue is full", 1013); return; }
        const file: FileRecord = {
          id, name: name.trim(), size, mimeType, sha256: sha256.toLowerCase(),
          createdAt: now, createdBy: peer.id, version: ++board.version, replicas: new Set([peer.id]), uploading: false
        };
        board.files.set(id, file);
        const publicRecord = publicFile(file);
        broadcast(board, { type: "file-added", file: publicRecord });
        return;
      }

      if (data.type === "replica-failed") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type", "fileId"]) ||
            typeof data.fileId !== "string" || !FILE_ID_PATTERN.test(data.fileId)) {
          fail(socket, "Invalid replica failure report");
          return;
        }
        const file = board.files.get(data.fileId);
        if (file && file.createdBy !== peer.id) {
          const owner = board.peers.get(file.createdBy);
          if (owner) send(owner.socket, { type: "replica-failed", fileId: file.id, peerId: peer.id });
        }
        return;
      }

      if (data.type === "replica-batch") {
        if (!hasOnlyKeys(data, ["type", "replicas"]) || !Array.isArray(data.replicas) || data.replicas.length > 100) {
          fail(socket, "Invalid replica status batch");
          return;
        }
        for (const item of data.replicas) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            fail(socket, "Invalid replica status");
            return;
          }
          const value = item as Record<string, unknown>;
          if (!hasOnlyKeys(value, ["fileId", "available"]) ||
              typeof value.fileId !== "string" || !FILE_ID_PATTERN.test(value.fileId) ||
              typeof value.available !== "boolean") {
            fail(socket, "Invalid replica status");
            return;
          }
          if (board.tombstones.has(value.fileId)) continue;
          const file = board.files.get(value.fileId);
          if (!file) continue;
          const hadReplica = file.replicas.has(peer.id);
          const wasUploading = file.uploading;
          if (value.available) {
            file.replicas.add(peer.id);
            if (file.createdBy !== peer.id) file.uploading = false;
          } else {
            file.replicas.delete(peer.id);
          }
          if (hadReplica !== value.available || wasUploading !== file.uploading) {
            file.version = ++board.version;
            broadcast(board, { type: "file-updated", file: publicFile(file) });
          }
        }
        return;
      }

      if (data.type === "upload-lock-request") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type"])) { fail(socket, "Invalid upload lock request"); return; }
        if (board.activeUploaderPeerId === peer.id) { send(socket, { type: "upload-lock-granted" }); return; }
        if (!board.uploadQueue.includes(peer.id)) board.uploadQueue.push(peer.id);
        grantNextUploader(board);
        send(socket, { type: "upload-lock-state", activePeerId: board.activeUploaderPeerId, queue: [...board.uploadQueue] });
        return;
      }
      if (data.type === "upload-lock-release") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type"])) { fail(socket, "Invalid upload lock release"); return; }
        if (board.activeUploaderPeerId === peer.id) board.activeUploaderPeerId = null;
        board.uploadQueue = board.uploadQueue.filter((id) => id !== peer.id);
        grantNextUploader(board);
        return;
      }

      if (data.type === "cancel-upload") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type", "fileId"]) ||
            typeof data.fileId !== "string" || !FILE_ID_PATTERN.test(data.fileId)) {
          fail(socket, "Invalid upload cancellation");
          return;
        }
        const pending = board.files.get(data.fileId);
        // Only the original uploader may cancel a still-pending upload. If a
        // receiver has already committed a replica, preserve that completed file.
        if (pending?.createdBy === peer.id && pending.uploading) {
          board.files.delete(data.fileId);
          broadcast(board, { type: "catalogue-snapshot", files: [...board.files.values()].map(publicFile) });
        }
        return;
      }

      if (data.type === "replica-ready" || data.type === "replica-lost") {
        if (!hasOnlyKeys(data, ["type", "fileId"])) { fail(socket, "Invalid replica payload"); return; }
        const fileId = data.fileId;
        if (typeof fileId !== "string" || !FILE_ID_PATTERN.test(fileId)) { fail(socket, "Invalid file ID"); return; }
        if (board.tombstones.has(fileId)) { send(socket, { type: "replica-rejected", fileId, reason: "deleted" }); return; }
        const file = board.files.get(fileId);
        if (!file) { send(socket, { type: "replica-rejected", fileId, reason: "unknown-file" }); return; }
        if (data.type === "replica-ready") {
          file.replicas.add(peer.id);
          // A remote replica is proof that the streamed transfer finished and
          // the receiver committed a durable copy. The source's own local save
          // is not enough to expose a live-stream upload in the shared drop.
          if (file.createdBy !== peer.id) file.uploading = false;
        } else file.replicas.delete(peer.id);
        file.version = ++board.version;
        broadcast(board, { type: "file-updated", file: publicFile(file) });
        return;
      }

      if (data.type === "save-notepad") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type", "text"]) ||
            typeof data.text !== "string" || Buffer.byteLength(data.text, "utf8") > 48 * 1024) {
          fail(socket, "Invalid shared notepad content");
          return;
        }
        board.notepad = data.text;
        board.notepadRevision += 1;
        board.lastActivityAt = now;
        broadcast(board, {
          type: "notepad-updated",
          text: board.notepad,
          revision: board.notepadRevision,
          updatedAt: now
        });
        return;
      }

      if (data.type === "clear-notepad") {
        if (!board.dropMode || !hasOnlyKeys(data, ["type"])) {
          fail(socket, "Invalid shared notepad clear request");
          return;
        }
        board.notepad = "";
        board.notepadRevision += 1;
        board.lastActivityAt = now;
        broadcast(board, {
          type: "notepad-updated",
          text: "",
          revision: board.notepadRevision,
          updatedAt: now
        });
        return;
      }

      if (data.type === "remove-file") {
        if (!hasOnlyKeys(data, ["type", "fileId"])) { fail(socket, "Invalid deletion payload"); return; }
        const fileId = data.fileId;
        if (typeof fileId !== "string" || !FILE_ID_PATTERN.test(fileId)) { fail(socket, "Invalid file ID"); return; }
        if (board.tombstones.has(fileId)) { send(socket, { type: "file-removed", tombstone: board.tombstones.get(fileId) }); return; }
        if (!board.files.has(fileId)) { send(socket, { type: "file-rejected", fileId, reason: "unknown-file" }); return; }
        if (board.tombstones.size >= MAX_TOMBSTONES_PER_BOARD) { fail(socket, "Board deletion history is full", 1013); return; }
        const tombstone: Tombstone = {
          fileId, version: ++board.version, deletedAt: now, deletedBy: peer.id
        };
        board.files.delete(fileId);
        board.tombstones.set(fileId, tombstone);
        broadcast(board, { type: "file-removed", tombstone });
        return;
      }

      if (data.type === "connect-request") {
        if (!hasOnlyKeys(data, ["type", "targetPeerId"]) ||
            typeof data.targetPeerId !== "string" || !PEER_ID_PATTERN.test(data.targetPeerId)) {
          fail(socket, "Invalid peer connection request");
          return;
        }
        const target = board.peers.get(data.targetPeerId);
        if (!target) { send(socket, { type: "signal-failed", targetPeerId: data.targetPeerId, reason: "peer-offline" }); return; }
        send(target.socket, { type: "connect-request", fromPeerId: peer.id });
        return;
      }

      if (data.type === "offer" || data.type === "answer" || data.type === "ice") {
        const targetPeerId = data.targetPeerId;
        const payload = data.payload;
        if (typeof targetPeerId !== "string" || !PEER_ID_PATTERN.test(targetPeerId) ||
            !isValidSignalPayload(data.type, payload) ||
            JSON.stringify(payload).length > MAX_SIGNAL_BYTES) {
          fail(socket, "Invalid peer signaling payload");
          return;
        }
        const target = board.peers.get(targetPeerId);
        if (!target) { send(socket, { type: "signal-failed", targetPeerId, reason: "peer-offline" }); return; }
        send(target.socket, { type: data.type, fromPeerId: peer.id, payload });
        return;
      }

      fail(socket, "Unsupported board message type");
    });

    socket.on("close", cleanup);
    socket.on("error", cleanup);
  });

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [boardId, board] of boards) {
      for (const [peerId, peer] of board.peers) {
        if (now - peer.lastSeenAt > PEER_TTL_MS) {
          board.peers.delete(peerId);
          for (const file of board.files.values()) file.replicas.delete(peerId);
          peer.socket.close(1001, "Presence lease expired");
          if (board.dropMode && board.peers.size === 0) {
            // Keep the drop through transient disconnects for the configured grace period.
            board.lastActivityAt = now;
          }
          broadcast(board, { type: "peer-left", peerId });
          broadcast(board, { type: "catalogue-snapshot", files: [...board.files.values()].map(publicFile) });
        }
      }
      if (board.dropMode && board.peers.size === 0 && (board.files.size > 0 || board.notepad.length > 0) && now - board.lastActivityAt >= DROP_IDLE_TTL_MS) {
        board.files.clear();
        board.tombstones.clear();
        board.notepad = "";
        board.notepadRevision += 1;
        board.version += 1;
        board.generation += 1;
        board.lastActivityAt = now;
        broadcast(board, { type: "drop-cleared", generation: board.generation, reason: "inactive" });
      }
      if (board.dropMode && board.peers.size === 0 && board.files.size === 0 && now - board.lastActivityAt > BOARD_TTL_MS) boards.delete(boardId);
      else if (!board.dropMode && now - board.touchedAt > BOARD_TTL_MS) boards.delete(boardId);
    }
  }, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();
  server.once("close", () => clearInterval(cleanupTimer));
}
