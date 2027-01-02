"use client";

type Role = "sender" | "receiver";
export type TransferProgress = { fileName: string; sent: number; total: number; direction: "sending" | "receiving"; complete?: boolean };
type LocalWritable = { write(data: BufferSource): Promise<void>; seek(position: number): Promise<void>; truncate(size: number): Promise<void>; close(): Promise<void>; abort(): Promise<void> };
type LocalFileHandle = { kind: "file"; createWritable(options?: { keepExistingData?: boolean }): Promise<LocalWritable>; getFile(): Promise<File> };
type LocalDirectoryHandle = { getFileHandle(name: string, options: { create: boolean }): Promise<LocalFileHandle>; removeEntry(name: string): Promise<void>; entries(): AsyncIterable<[string, LocalFileHandle]> };
export type IncomingFileOffer = { transferId: string; name: string; size: number; mimeType: string; resume?: boolean; fileId?: string };
export type ReceivedFile = { name: string; size: number; mimeType: string; handle: LocalFileHandle; storageName: string; checkpointName: string; boardFileId?: string };

export type ResumeOffer = { transferId: string; name: string; size: number; mimeType: string; committedOffset: number; hashChain: string; updatedAt: number; boardFileId?: string };

export type ReceiveCheckpoint = {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  committedOffset: number;
  hashChain: string;
  storageName: string;
  updatedAt: number;
  boardFileId?: string;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lists durable receiver checkpoints from OPFS.
 * Checkpoint JSON and referenced files are untrusted and validated before being returned.
 * The sender must still verify the selected source-file prefix before the receiver accepts resume.
 */
export async function listReceiveCheckpoints(): Promise<ReceiveCheckpoint[]> {
  const directory = await getOpfsDirectory();
  const checkpoints: ReceiveCheckpoint[] = [];

  for await (const [entryName, entryHandle] of directory.entries()) {
    if (!entryName.startsWith("blitz-share-") || !entryName.endsWith(".json")) continue;
    if (entryHandle.kind !== "file") continue;

    let metadata: unknown;
    try {
      const metadataFile = await entryHandle.getFile();
      if (metadataFile.size > 16 * 1024) {
        await directory.removeEntry(entryName).catch(() => undefined);
        continue;
      }
      metadata = JSON.parse(await metadataFile.text()) as unknown;
    } catch {
      await directory.removeEntry(entryName).catch(() => undefined);
      continue;
    }

    if (!isRecord(metadata)) {
      await directory.removeEntry(entryName).catch(() => undefined);
      continue;
    }

    const {
      protocolVersion, transferId, name, size, mimeType,
      committedOffset, hashChain, storageName, updatedAt, boardFileId
    } = metadata;
export type ReceivedFile = { name: string; size: number; mimeType: string; handle: LocalFileHandle; storageName: string; checkpointName: string; boardFileId?: string };

export type ResumeOffer = { transferId: string; name: string; size: number; mimeType: string; committedOffset: number; hashChain: string; updatedAt: number };

export type ReceiveCheckpoint = {
  transferId: string;
  name: string;
  size: number;
  mimeType: string;
  committedOffset: number;
  hashChain: string;
  storageName: string;
  updatedAt: number;
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lists durable receiver checkpoints from OPFS.
 * Checkpoint JSON and referenced files are untrusted and validated before being returned.
 * The sender must still verify the selected source-file prefix before the receiver accepts resume.
 */
export async function listReceiveCheckpoints(): Promise<ReceiveCheckpoint[]> {
  const directory = await getOpfsDirectory();
  const checkpoints: ReceiveCheckpoint[] = [];

  for await (const [entryName, entryHandle] of directory.entries()) {
    if (!entryName.startsWith("blitz-share-") || !entryName.endsWith(".json")) continue;
    if (entryHandle.kind !== "file") continue;

    let metadata: unknown;
    try {
      const metadataFile = await entryHandle.getFile();
      if (metadataFile.size > 16 * 1024) {
        await directory.removeEntry(entryName).catch(() => undefined);
        continue;
      }
      metadata = JSON.parse(await metadataFile.text()) as unknown;
    } catch {
      await directory.removeEntry(entryName).catch(() => undefined);
      continue;
    }

    if (!isRecord(metadata)) {
      await directory.removeEntry(entryName).catch(() => undefined);
      continue;
    }

    const {
      protocolVersion, transferId, name, size, mimeType,
      committedOffset, hashChain, storageName, updatedAt
    } = metadata;

    const valid =
      protocolVersion === 1 &&
      typeof transferId === "string" && UUID_PATTERN.test(transferId) &&
      entryName === `blitz-share-${transferId}.json` &&
      typeof name === "string" && name.length > 0 && name.length <= 255 &&
      Number.isSafeInteger(size) && (size as number) >= 0 &&
      typeof mimeType === "string" && mimeType.length <= 255 &&
      Number.isSafeInteger(committedOffset) && (committedOffset as number) >= 0 &&
      (committedOffset as number) <= (size as number) &&
      typeof hashChain === "string" && HASH_PATTERN.test(hashChain) &&
      typeof storageName === "string" && UUID_PATTERN.test(storageName) &&
      Number.isSafeInteger(updatedAt) && (updatedAt as number) > 0 &&
      (boardFileId === undefined || (typeof boardFileId === "string" && UUID_PATTERN.test(boardFileId)));

    if (!valid) {
      await directory.removeEntry(entryName).catch(() => undefined);
      continue;
    }

    try {
      const dataHandle = await directory.getFileHandle(storageName as string, { create: false });
      const dataFile = await dataHandle.getFile();
      if (dataFile.size < (committedOffset as number) || dataFile.size > (size as number)) {
        await directory.removeEntry(entryName).catch(() => undefined);
        await directory.removeEntry(storageName as string).catch(() => undefined);
        continue;
      }
    } catch {
      await directory.removeEntry(entryName).catch(() => undefined);
      continue;
    }

    checkpoints.push({
      transferId: transferId as string,
      name: name as string,
      size: size as number,
      mimeType: mimeType as string,
      committedOffset: committedOffset as number,
      hashChain: hashChain as string,
      storageName: storageName as string,
      updatedAt: updatedAt as number,
      ...(typeof boardFileId === "string" ? { boardFileId } : {})
    });
  }

  return checkpoints.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteReceiveCheckpoint(checkpoint: ReceiveCheckpoint): Promise<void> {
  if (!UUID_PATTERN.test(checkpoint.transferId) || !UUID_PATTERN.test(checkpoint.storageName)) {
    throw new Error("This checkpoint identifier is invalid.");
  }
  const stored = (await listReceiveCheckpoints()).find((item) =>
    item.transferId === checkpoint.transferId && item.storageName === checkpoint.storageName
  );
  if (!stored) throw new Error("This saved checkpoint no longer exists or is invalid.");

  const directory = await getOpfsDirectory();
  await directory.removeEntry(stored.storageName).catch(() => undefined);
  await directory.removeEntry(`blitz-share-${stored.transferId}.json`).catch(() => undefined);
}

export type SessionOptions = {
  roomId: string;
  role: Role;
  reconnectToken: string;
  receiverReconnectToken?: string;
  signalingUrl?: string;
  localOnly?: boolean;
  bidirectional?: boolean;
  signalTransport?: { send: (message: { type: string; payload?: unknown }) => void };
  encryptionKey: CryptoKey | null;
  transferKeyValue?: string;
  onStatus: (status: string) => void;
  onProgress: (progress: TransferProgress | null) => void;
  onReceived: (file: ReceivedFile) => void;
  onIncomingOffer?: (offer: IncomingFileOffer) => Promise<boolean>;
  onControlMessage?: (message: Record<string, unknown>) => void | Promise<void>;
  onResumeOffers: (offers: ResumeOffer[]) => void;
  onError: (message: string) => void;
};

// Keep each encrypted SCTP message below the widely supported 64 KiB limit,
// while reducing per-message hashing, encryption, and storage overhead.
const CHUNK_SIZE = 48 * 1024;
const BUFFER_LIMIT = 4 * 1024 * 1024;
const GCM_IV_SIZE = 12;
const CHECKPOINT_INTERVAL_CHUNKS = 128;

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function createTransferKey() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const encryptionKey = await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  return { encryptionKey, fragmentValue: toBase64Url(raw) };
}

export async function importTransferKey(fragmentValue: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(fragmentValue)) throw new Error("The share link is missing a valid encryption key. Open the complete link from the sender.");
  try {
    const base64 = fragmentValue.replace(/-/g, "+").replace(/_/g, "/") + "=";
    const binary = atob(base64);
    const raw = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    if (raw.byteLength !== 32) throw new Error("Invalid key length");
    return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  } catch {
    throw new Error("The share link contains an invalid encryption key.");
  }
}

async function updateHashChain(previous: Uint8Array, chunk: ArrayBuffer | Uint8Array) {
  const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
  const input = new Uint8Array(previous.length + bytes.length);
  input.set(previous, 0);
  input.set(bytes, previous.length);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", input.buffer as ArrayBuffer));
}
function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function computeHashChainPrefix(file: Blob, endOffset: number): Promise<Uint8Array> {
  if (!Number.isSafeInteger(endOffset) || endOffset < 0 || endOffset > file.size ||
      (endOffset !== file.size && endOffset % CHUNK_SIZE !== 0)) {
    throw new Error("Resume offset is not a valid source-file chunk boundary.");
  }
  let hashChain = new Uint8Array(32);
  for (let offset = 0; offset < endOffset; offset += CHUNK_SIZE) {
    const chunk = await file.slice(offset, Math.min(offset + CHUNK_SIZE, endOffset)).arrayBuffer();
    hashChain = await updateHashChain(hashChain, chunk);
  }
  return hashChain;
}
async function getOpfsDirectory(): Promise<LocalDirectoryHandle> {
  const storage = navigator.storage as StorageManager & { getDirectory?: () => Promise<unknown> };
  if (!storage.getDirectory) throw new Error("This browser does not support disk-backed receiving. Use a current Chromium-based browser.");
  return await storage.getDirectory() as unknown as LocalDirectoryHandle;
}
export async function saveReceivedFile(file: ReceivedFile) {
  const source = await file.handle.getFile();
  const pickerWindow = window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<LocalFileHandle> };
  if (pickerWindow.showSaveFilePicker) {
    const destination = await pickerWindow.showSaveFilePicker({ suggestedName: file.name });
    const writable = await destination.createWritable();
    await source.stream().pipeTo(new WritableStream<Uint8Array>({
      write: (chunk) => writable.write(chunk as unknown as BufferSource),
      close: () => writable.close(),
      abort: () => writable.abort()
    }));
  } else {
    const url = URL.createObjectURL(source);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = file.name;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const directory = await getOpfsDirectory();
  await directory.removeEntry(file.storageName).catch(() => undefined);
  await directory.removeEntry(file.checkpointName).catch(() => undefined);
}

export class P2PSession {
  private socket: WebSocket | null = null;
  private peer: RTCPeerConnection;
  private channel: RTCDataChannel | null = null;
  private options: SessionOptions;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private receiveWriter: LocalWritable | null = null;
  private receiveDirectory: LocalDirectoryHandle | null = null;
  private incoming: { transferId: string; name: string; size: number; mimeType: string; received: number; hashChain: Uint8Array; storageName: string; checkpointName: string; chunksSinceCheckpoint: number; pendingChunks: Uint8Array[]; pendingBytes: number; handle: LocalFileHandle; boardFileId?: string } | null = null;
  private dataQueue: Promise<void> = Promise.resolve();
  private closed = false;
  private transferCancelled = false;
  private rejectBufferWait: ((reason: Error) => void) | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private reconnectInFlight = false;
  private readonly maxReconnectAttempts = 3;
  private pendingResume: { transferId: string; offset: number; hashChain: string; resolve: () => void; reject: (error: Error) => void } | null = null;
  private pendingFileOffer: { transferId: string; resolve: (accepted: boolean) => void; reject: (error: Error) => void } | null = null;
  private heartbeatTimer: number | null = null;
  private sessionKeyReady = false;
  private transferReadyWaiters: Array<{ resolve: () => void; reject: (error: Error) => void }> = [];
  private iceServersReady: Promise<void> = Promise.resolve();
  private lastProgressAt = 0;

  constructor(options: SessionOptions) {
    this.options = options;
    const iceServers: RTCIceServer[] = [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun2.l.google.com:19302" },
      { urls: "stun:stun3.l.google.com:19302" },
      { urls: "stun:stun4.l.google.com:19302" }
    ];
    this.peer = new RTCPeerConnection({ iceServers: options.localOnly ? [] : iceServers, iceCandidatePoolSize: options.localOnly ? 0 : 6 });
    this.iceServersReady = options.localOnly ? Promise.resolve() : this.loadTurnServers(iceServers);

    this.peer.onicecandidate = (event) => {
      if (event.candidate) this.signal("ice", event.candidate.toJSON());
    };
    this.peer.onconnectionstatechange = () => {
      const state = this.peer.connectionState;
      if (state === "connected") {
        this.reconnectAttempts = 0;
        this.reconnectInFlight = false;
        if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.options.onStatus("Peer connected");
        return;
      }
      this.options.onStatus(`Connection: ${state}`);
      if (state === "disconnected" || state === "failed") this.scheduleIceRestart();
    };
    this.peer.ondatachannel = (event) => this.attachChannel(event.channel);

    if (!options.signalTransport) {
      if (!options.signalingUrl) throw new Error("A signaling URL or local signaling transport is required.");
      const socket = new WebSocket(options.signalingUrl);
      this.socket = socket;
      socket.onopen = () => {
        this.options.onStatus("Joining secure signaling room…");
        socket.send(JSON.stringify({ type: "join", roomId: options.roomId, role: options.role, reconnectToken: options.reconnectToken,
          ...(options.role === "sender" ? { receiverReconnectToken: options.receiverReconnectToken } : {}) }));
        this.heartbeatTimer = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "heartbeat" }));
        }, 30_000);
      };
      socket.onmessage = (event) => { void this.handleSignal(event.data); };
      socket.onerror = () => this.options.onError("Could not reach the signaling server. Check its URL and availability.");
      socket.onclose = (event) => {
        if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        if (!this.closed) {
          const detail = event.reason ? `: ${event.reason}` : "";
          this.options.onStatus(`Signaling connection closed (${event.code})${detail}`);
          if (event.code !== 1000) this.options.onError(event.reason
            ? `Signaling server closed the room (${event.code}): ${event.reason}`
            : `Signaling connection closed unexpectedly (${event.code}). Check the network and try joining again.`);
        }
      };
    }
  }

  private async loadTurnServers(fallbackServers: RTCIceServer[]) {
    const appDomain = process.env.NEXT_PUBLIC_METERED_APP_DOMAIN?.trim();
    const apiKey = process.env.NEXT_PUBLIC_METERED_API_KEY?.trim();

    // Keep STUN-only operation available when TURN is not configured or its API is down.
    if (!appDomain || !apiKey) {
      this.options.onStatus("STUN ready — TURN fallback is not configured");
      return;
    }

    const normalizedDomain = appDomain.replace("https://", "").replace("http://", "").replaceAll("/", "");
    if (!normalizedDomain.toLowerCase().endsWith(".metered.live") || normalizedDomain.includes("..")) {
      this.options.onStatus("TURN configuration is invalid — using direct connection fallback");
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      const response = await fetch(
        `https://${normalizedDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(apiKey)}`,
        { signal: controller.signal, cache: "no-store" }
      );
      if (!response.ok) throw new Error(`TURN credentials request failed (${response.status})`);
      const payload: unknown = await response.json();
      if (!Array.isArray(payload)) throw new Error("TURN provider returned an invalid ICE server list");

      const validServers = payload.filter((entry): entry is RTCIceServer => {
        if (!entry || typeof entry !== "object") return false;
        const server = entry as Partial<RTCIceServer>;
        const urls = server.urls;
        const hasTurnUrl = (Array.isArray(urls) ? urls : [urls]).some(
          (url) => typeof url === "string" && /^(turn|turns):/i.test(url)
        );
        return hasTurnUrl &&
          typeof server.username === "string" && server.username.length > 0 &&
          typeof server.credential === "string" && server.credential.length > 0;
      });
      if (validServers.length === 0) throw new Error("No authenticated TURN servers were returned");

      this.peer.setConfiguration({
        ...this.peer.getConfiguration(),
        iceServers: [...fallbackServers, ...validServers]
      });
      this.options.onStatus("TURN relay ready — negotiating the most reliable route");
    } catch (error) {
      const detail = error instanceof Error && error.name === "AbortError"
        ? "TURN provider timed out"
        : error instanceof Error ? error.message : "TURN provider unavailable";
      this.options.onStatus(`${detail}; trying direct connection`);
    } finally {
      window.clearTimeout(timeout);
    }
  }

  private scheduleIceRestart() {
    if (this.closed || this.options.role !== "sender" || this.reconnectTimer !== null ||
        this.reconnectInFlight || this.reconnectAttempts >= this.maxReconnectAttempts) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed || this.peer.connectionState === "connected") return;
      void this.restartIce();
    }, 4_000);
  }

  private async restartIce() {
    if (this.closed || this.reconnectInFlight || this.options.role !== "sender" ||
        (!this.options.signalTransport && this.socket?.readyState !== WebSocket.OPEN) || this.reconnectAttempts >= this.maxReconnectAttempts) return;
    this.reconnectInFlight = true;
    this.reconnectAttempts += 1;
    this.options.onStatus(`Reconnecting peer connection (${this.reconnectAttempts}/${this.maxReconnectAttempts})…`);
    try {
      this.peer.restartIce();
      const offer = await this.peer.createOffer();
      await this.peer.setLocalDescription(offer);
      this.signal("offer", offer);
    } catch {
      this.reconnectInFlight = false;
      this.options.onError("Automatic reconnection could not be negotiated. Try disconnecting and creating a new share link.");
      this.scheduleIceRestart();
    }
  }

  private signal(type: "offer" | "answer" | "ice", payload: unknown) {
    if (this.options.signalTransport) {
      this.options.signalTransport.send({ type, payload });
      return;
    }
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type, payload }));
  }

  async startLocalOffer() {
    if (!this.options.localOnly || !this.options.signalTransport || this.options.role !== "sender") {
      throw new Error("Local offer setup requires a local-only sender session.");
    }
    await this.iceServersReady;
    this.channel = this.peer.createDataChannel("blitz-transfer", { ordered: true });
    this.attachChannel(this.channel);
    const offer = await this.peer.createOffer();
    await this.peer.setLocalDescription(offer);
    this.signal("offer", offer);
  }

  receiveLocalSignal(message: { type: string; payload?: unknown }) {
    if (!this.options.localOnly || !this.options.signalTransport) return;
    void this.handleSignal(JSON.stringify(message));
  }

  private async handleSignal(raw: string) {
    try {
      const message = JSON.parse(raw) as { type: string; peerCount?: number; payload?: RTCSessionDescriptionInit | RTCIceCandidateInit };
      if (message.type === "joined") {
        this.options.onStatus(message.peerCount === 1 ? "Waiting for receiver to join…" : "Joined room. Connecting…");
        return;
      }
      if (message.type === "peer-joined" && this.options.role === "sender") {
        await this.iceServersReady;
        this.options.onStatus("Receiver joined. Negotiating connection…");
        this.channel = this.peer.createDataChannel("blitz-transfer", { ordered: true });
        this.attachChannel(this.channel);
        const offer = await this.peer.createOffer();
        await this.peer.setLocalDescription(offer);
        this.signal("offer", offer);
        return;
      }
      if (message.type === "offer" && message.payload && this.options.role === "receiver") {
        await this.iceServersReady;
        await this.peer.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
        await this.flushCandidates();
        const answer = await this.peer.createAnswer();
        await this.peer.setLocalDescription(answer);
        this.signal("answer", answer);
        return;
      }
      if (message.type === "answer" && message.payload && this.options.role === "sender") {
        await this.peer.setRemoteDescription(message.payload as RTCSessionDescriptionInit);
        await this.flushCandidates();
        this.reconnectInFlight = false;
        if (this.peer.connectionState !== "connected") this.scheduleIceRestart();
        return;
      }
      if (message.type === "ice" && message.payload) {
        const candidate = message.payload as RTCIceCandidateInit;
        if (this.peer.remoteDescription) await this.peer.addIceCandidate(candidate);
        else this.pendingCandidates.push(candidate);
        return;
      }
      if (message.type === "peer-left") this.options.onStatus("The other device left the room");
      if (message.type === "room-expired") this.options.onError("This share room expired. Create a new link.");
    } catch {
      this.options.onError("Signaling negotiation failed.");
    }
  }

  private async flushCandidates() {
    for (const candidate of this.pendingCandidates) {
      await this.peer.addIceCandidate(candidate);
    }
    this.pendingCandidates = [];
  }

  private reportProgress(
    progress: TransferProgress | null,
    force = false,
    clearDirection?: "sending" | "receiving"
  ) {
    if (progress === null) {
      if (clearDirection) {
        this.options.onProgress({
          fileName: "",
          sent: 0,
          total: 0,
          direction: clearDirection,
          complete: true
        });
      } else {
        this.options.onProgress(null);
      }
      return;
    }
    const now = Date.now();
    if (force || progress.sent >= progress.total || now - this.lastProgressAt >= 200) {
      this.lastProgressAt = now;
      this.options.onProgress(progress);
    }
  }

  private attachChannel(channel: RTCDataChannel) {
    this.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = BUFFER_LIMIT / 2;
    channel.onopen = () => {
      if (this.options.role === "sender" && this.options.transferKeyValue) {
        channel.send(JSON.stringify({ type: "session-key", key: this.options.transferKeyValue }));
        this.options.onStatus("Connected — securing the receiver…");
      } else if (this.options.encryptionKey) {
        this.markTransferReady();
        this.options.onStatus(this.options.role === "sender" ? "Connected — ready to transfer" : "Connected — ready to receive");
      } else {
        this.options.onStatus("Connected — waiting for sender security setup…");
      }
      if (this.options.role === "receiver" || this.options.bidirectional) void this.advertiseResumeCheckpoints();
    };
    channel.onclose = () => {
      if (this.channel !== channel) return;
      this.options.onStatus("Transfer channel closed — saved checkpoint preserved");
      this.pendingResume?.reject(new Error("Connection closed before resume confirmation."));
      this.pendingResume = null;
      void this.suspendIncoming();
    };
    channel.onerror = () => this.options.onError("The peer-to-peer data channel reported an error.");
    channel.onmessage = (event) => {
      this.dataQueue = this.dataQueue
        .then(() => this.handleData(event.data))
        .catch(() => {
          void this.discardIncoming();
          this.reportProgress(null, false, "receiving");
          this.options.onError("Could not decrypt incoming data. The transfer was discarded.");
        });
    };
  }

  private async advertiseResumeCheckpoints() {
    try {
      const checkpoints = await listReceiveCheckpoints();
      const channel = this.channel;
      if (!channel || channel.readyState !== "open") return;
      channel.send(JSON.stringify({
        type: "resume-offers",
        checkpoints: checkpoints.map(({ transferId, name, size, mimeType, committedOffset, hashChain, updatedAt, boardFileId }) =>
          ({ transferId, name, size, mimeType, committedOffset, hashChain, updatedAt, ...(boardFileId ? { boardFileId } : {}) }))
      }));
    } catch {
      this.options.onError("Could not inspect saved transfer checkpoints.");
    }
  }

  private async handleData(data: string | ArrayBuffer) {
    if (typeof data === "string") {
      let messageType: string | null = null;
      try {
        const message = JSON.parse(data) as { type: string; transferId?: string; fileId?: string; name?: string; size?: number; mimeType?: string; sha256Chain?: string; offset?: number; hashChain?: string; checkpoints?: unknown; key?: string; payload?: unknown };
        messageType = message.type;
        if (message.type === "board-control" && isRecord(message.payload)) {
          void Promise.resolve(this.options.onControlMessage?.(message.payload)).catch((error) => {
            this.options.onError(error instanceof Error ? error.message : "Could not handle the board peer request.");
          });
          return;
        }
        if (message.type === "session-key" && this.options.role === "receiver" && typeof message.key === "string") {
          this.options.encryptionKey = await importTransferKey(message.key);
          this.markTransferReady();
          this.channel?.send(JSON.stringify({ type: "session-key-ready" }));
          this.options.onStatus("Connected — ready to receive");
          return;
        }
        if (message.type === "session-key-ready" && this.options.role === "sender") {
          this.markTransferReady();
          this.options.onStatus("Connected — ready to transfer");
          return;
        }
        if (message.type === "resume-offers" && (this.options.role === "sender" || this.options.bidirectional) && Array.isArray(message.checkpoints)) {
          const offers = message.checkpoints.filter((item): item is ResumeOffer => {
            if (!isRecord(item)) return false;
            return typeof item.transferId === "string" && UUID_PATTERN.test(item.transferId) &&
              typeof item.name === "string" && item.name.length > 0 && item.name.length <= 255 &&
              Number.isSafeInteger(item.size) && (item.size as number) >= 0 &&
              typeof item.mimeType === "string" && item.mimeType.length <= 255 &&
              Number.isSafeInteger(item.committedOffset) && (item.committedOffset as number) >= 0 &&
              (item.committedOffset as number) <= (item.size as number) &&
              typeof item.hashChain === "string" && HASH_PATTERN.test(item.hashChain) &&
              Number.isSafeInteger(item.updatedAt) && (item.updatedAt as number) > 0 &&
              (item.boardFileId === undefined || (typeof item.boardFileId === "string" && UUID_PATTERN.test(item.boardFileId)));
          });
          this.options.onResumeOffers(offers);
          return;
        }
        if (message.type === "resume-reject" && (this.options.role === "sender" || this.options.bidirectional) && this.pendingResume &&
            message.transferId === this.pendingResume.transferId) {
          this.pendingResume.reject(new Error("The receiver declined the resume request."));
          this.pendingResume = null;
          return;
        }
        if (message.type === "resume-ready" && (this.options.role === "sender" || this.options.bidirectional) && this.pendingResume &&
            message.transferId === this.pendingResume.transferId && message.offset === this.pendingResume.offset &&
            message.hashChain === this.pendingResume.hashChain) {
          this.pendingResume.resolve();
          this.pendingResume = null;
          return;
        }
        if (message.type === "resume-start" && (this.options.role === "receiver" || this.options.bidirectional)) {
          if (this.incoming || typeof message.transferId !== "string" || !UUID_PATTERN.test(message.transferId) ||
              (message.fileId !== undefined && (typeof message.fileId !== "string" || !UUID_PATTERN.test(message.fileId))) ||
              typeof message.name !== "string" || typeof message.mimeType !== "string" ||
              !Number.isSafeInteger(message.size) || !Number.isSafeInteger(message.offset) ||
              typeof message.hashChain !== "string" || !HASH_PATTERN.test(message.hashChain)) {
            this.options.onError("Resume request is invalid or another transfer is active.");
            return;
          }
          const checkpoint = (await listReceiveCheckpoints()).find((item) => item.transferId === message.transferId);
          if (!checkpoint || checkpoint.name !== message.name || checkpoint.size !== message.size ||
              checkpoint.mimeType !== message.mimeType || checkpoint.boardFileId !== message.fileId || checkpoint.committedOffset !== message.offset ||
              checkpoint.hashChain !== message.hashChain) {
            this.options.onError("Saved checkpoint does not match this resume request. No data was changed.");
            return;
          }
          const accepted = this.options.onIncomingOffer ? await this.options.onIncomingOffer({
            transferId: checkpoint.transferId, name: checkpoint.name, size: checkpoint.size,
            mimeType: checkpoint.mimeType, resume: true, ...(checkpoint.boardFileId ? { fileId: checkpoint.boardFileId } : {})
          }) : true;
          if (!accepted) {
            this.channel?.send(JSON.stringify({ type: "resume-reject", transferId: checkpoint.transferId }));
            this.options.onStatus("Resume request declined");
            return;
          }
          const directory = await getOpfsDirectory();
          const handle = await directory.getFileHandle(checkpoint.storageName, { create: false });
          const writer = await handle.createWritable({ keepExistingData: true });
          await writer.truncate(checkpoint.committedOffset);
          await writer.seek(checkpoint.committedOffset);
          this.receiveDirectory = directory;
          this.receiveWriter = writer;
          this.incoming = {
            transferId: checkpoint.transferId, name: checkpoint.name, size: checkpoint.size,
            mimeType: checkpoint.mimeType, received: checkpoint.committedOffset,
            hashChain: Uint8Array.from(checkpoint.hashChain.match(/../g) ?? [], (byte) => parseInt(byte, 16)),
            storageName: checkpoint.storageName, checkpointName: `blitz-share-${checkpoint.transferId}.json`,
            chunksSinceCheckpoint: 0, pendingChunks: [], pendingBytes: 0, handle,
            ...(checkpoint.boardFileId ? { boardFileId: checkpoint.boardFileId } : {})
          };
          this.channel?.send(JSON.stringify({ type: "resume-ready", transferId: checkpoint.transferId,
            offset: checkpoint.committedOffset, hashChain: checkpoint.hashChain }));
          this.reportProgress({ fileName: checkpoint.name, sent: checkpoint.committedOffset, total: checkpoint.size, direction: "receiving" });
          this.options.onStatus("Verified checkpoint restored — resuming transfer");
          return;
        }
        if (message.type === "file-accept" || message.type === "file-reject") {
          if ((this.options.role === "sender" || this.options.bidirectional) && this.pendingFileOffer &&
              message.transferId === this.pendingFileOffer.transferId) {
            const pending = this.pendingFileOffer;
            this.pendingFileOffer = null;
            pending.resolve(message.type === "file-accept");
          }
          return;
        }
        if (message.type === "file-offer" && (this.options.role === "receiver" || this.options.bidirectional)) {
          if (typeof message.transferId !== "string" || !UUID_PATTERN.test(message.transferId) ||
              (message.fileId !== undefined && (typeof message.fileId !== "string" || !UUID_PATTERN.test(message.fileId))) ||
              typeof message.name !== "string" || !message.name.trim() || message.name.length > 255 ||
              !Number.isSafeInteger(message.size) || (message.size ?? -1) < 0 ||
              (message.mimeType !== undefined && (typeof message.mimeType !== "string" || message.mimeType.length > 255))) {
            this.options.onError("Received an invalid file offer.");
            return;
          }
          const offer: IncomingFileOffer = {
            transferId: message.transferId,
            name: message.name,
            size: message.size as number,
            mimeType: typeof message.mimeType === "string" ? message.mimeType : "application/octet-stream",
            ...(typeof message.fileId === "string" ? { fileId: message.fileId } : {})
          };
          const accepted = this.options.onIncomingOffer ? await this.options.onIncomingOffer(offer) : true;
          if (this.channel?.readyState === "open") {
            this.channel.send(JSON.stringify({ type: accepted ? "file-accept" : "file-reject", transferId: offer.transferId }));
          }
          this.options.onStatus(accepted ? "File offer accepted — receiving…" : "File offer declined");
          return;
        }
        if (message.type === "transfer-cancel") {
          this.transferCancelled = true;
          this.rejectBufferWait?.(new Error("Transfer cancelled by the other device."));
          await this.discardIncoming();
          this.reportProgress(null, false, "receiving");
          this.options.onStatus("Transfer cancelled by sender");
          return;
        }
        if (message.type === "file-start" && (this.options.role === "receiver" || this.options.bidirectional) && typeof message.name === "string" && message.name.length > 0 && message.name.length <= 255 &&
            (message.fileId === undefined || (typeof message.fileId === "string" && UUID_PATTERN.test(message.fileId))) &&
            typeof message.transferId === "string" && UUID_PATTERN.test(message.transferId) &&
            Number.isSafeInteger(message.size) && (message.size ?? -1) >= 0 &&
            (message.mimeType === undefined || (typeof message.mimeType === "string" && message.mimeType.length <= 255))) {
          if (this.incoming) await this.discardIncoming();
          const estimate = await navigator.storage.estimate();
          if (typeof estimate.quota === "number" && typeof estimate.usage === "number" &&
              (message.size as number) > Math.max(0, estimate.quota - estimate.usage)) {
            throw new Error("Not enough browser storage is available for this file.");
          }
          const directory = this.receiveDirectory ?? await getOpfsDirectory();
          this.receiveDirectory = directory;
          const storageName = crypto.randomUUID();
          const checkpointName = `blitz-share-${message.transferId}.json`;
          const handle = await directory.getFileHandle(storageName, { create: true });
          this.receiveWriter = await handle.createWritable();
          this.incoming = {
            transferId: message.transferId,
            name: message.name,
            size: message.size as number,
            mimeType: typeof message.mimeType === "string" ? message.mimeType : "application/octet-stream",
            received: 0, hashChain: new Uint8Array(32), storageName, checkpointName, chunksSinceCheckpoint: 0, pendingChunks: [], pendingBytes: 0, handle,
            ...(typeof message.fileId === "string" ? { boardFileId: message.fileId } : {})
          };
          await this.commitReceiveCheckpoint(this.incoming);
          this.reportProgress({ fileName: this.incoming.name, sent: 0, total: this.incoming.size, direction: "receiving" });
        } else if (message.type === "file-end" && this.incoming) {
          const file = this.incoming;
          if (message.transferId !== file.transferId || file.received !== file.size || typeof message.sha256Chain !== "string" || toHex(file.hashChain) !== message.sha256Chain) {
            await this.discardIncoming();
            this.reportProgress(null, false, "receiving");
            this.options.onError("File integrity verification failed. The incomplete file was discarded.");
          } else {
            await this.flushIncoming(file);
            await this.receiveWriter?.close();
            this.receiveWriter = null;
            await this.receiveDirectory?.removeEntry(file.checkpointName).catch(() => undefined);
            this.options.onReceived({ name: file.name, size: file.size, mimeType: file.mimeType, handle: file.handle, storageName: file.storageName, checkpointName: file.checkpointName, ...(file.boardFileId ? { boardFileId: file.boardFileId } : {}) });
            this.incoming = null;
            this.reportProgress(null, false, "receiving");
            this.options.onStatus("Received and verified " + file.name);
            void this.advertiseResumeCheckpoints();
          }
        } else {
          this.options.onError(`Received an unsupported transfer message (${typeof message.type === "string" ? message.type : "unknown"}).`);
        }
      } catch (cause) {
        if (messageType === "resume-start") {
          try { await this.receiveWriter?.close(); } catch { /* preserve the committed checkpoint */ }
          this.receiveWriter = null;
          this.incoming = null;
        } else {
          await this.discardIncoming();
        }
        this.options.onError(cause instanceof Error ? cause.message : "Received an invalid transfer message.");
      }
      return;
    }

    if (!this.incoming || !this.receiveWriter) return;
    const encryptionKey = this.options.encryptionKey;
    if (!encryptionKey) throw new Error("The sender has not established the secure transfer key.");
    if (data.byteLength <= GCM_IV_SIZE + 16) throw new Error("Encrypted chunk is too small.");
    const iv = data.slice(0, GCM_IV_SIZE);
    const ciphertext = data.slice(GCM_IV_SIZE);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, encryptionKey, ciphertext);
    if (this.incoming.received + plaintext.byteLength > this.incoming.size) {
      await this.discardIncoming();
      this.reportProgress(null, false, "receiving");
      this.options.onError("Received more data than the announced file size. Transfer discarded.");
      return;
    }
    this.incoming.hashChain = await updateHashChain(this.incoming.hashChain, plaintext);
    this.incoming.pendingChunks.push(new Uint8Array(plaintext));
    this.incoming.pendingBytes += plaintext.byteLength;
    this.incoming.received += plaintext.byteLength;
    this.incoming.chunksSinceCheckpoint += 1;
    // OPFS writes are much more efficient in ~1 MiB batches than one 48–60 KiB
    // write per SCTP message. Keep the in-memory batch bounded.
    if (this.incoming.pendingBytes >= 1024 * 1024) await this.flushIncoming(this.incoming);
    if (this.incoming.chunksSinceCheckpoint >= CHECKPOINT_INTERVAL_CHUNKS) {
      await this.commitReceiveCheckpoint(this.incoming);
    }
    this.reportProgress({
      fileName: this.incoming.name,
      sent: Math.min(this.incoming.received, this.incoming.size),
      total: this.incoming.size,
      direction: "receiving"
    });
  }

  private async flushIncoming(file: NonNullable<P2PSession["incoming"]>) {
    if (file.pendingBytes === 0) return;
    if (!this.receiveWriter) throw new Error("Receiver storage is not ready.");
    const batch = new Uint8Array(file.pendingBytes);
    let offset = 0;
    for (const chunk of file.pendingChunks) {
      batch.set(chunk, offset);
      offset += chunk.byteLength;
    }
    await this.receiveWriter.write(batch.buffer);
    file.pendingChunks = [];
    file.pendingBytes = 0;
  }

  private async commitReceiveCheckpoint(file: NonNullable<P2PSession["incoming"]>) {
    if (!this.receiveDirectory || !this.receiveWriter) throw new Error("Receiver storage is not ready.");
    await this.flushIncoming(file);
    await this.receiveWriter.close();
    this.receiveWriter = null;
    const checkpoint = {
      protocolVersion: 1,
      transferId: file.transferId,
      name: file.name,
      size: file.size,
      mimeType: file.mimeType,
      committedOffset: file.received,
      hashChain: toHex(file.hashChain),
      storageName: file.storageName,
      updatedAt: Date.now()
    };
    const metadataHandle = await this.receiveDirectory.getFileHandle(file.checkpointName, { create: true });
    const metadataWriter = await metadataHandle.createWritable();
    await metadataWriter.write(new TextEncoder().encode(JSON.stringify(checkpoint)));
    await metadataWriter.close();
    this.receiveWriter = await file.handle.createWritable({ keepExistingData: true });
    await this.receiveWriter.seek(file.received);
    file.chunksSinceCheckpoint = 0;
  }

  private async suspendIncoming() {
    await this.dataQueue.catch(() => undefined);
    const file = this.incoming;
    if (file && this.receiveWriter) {
      try {
        // Commit every successfully received byte before the peer disconnects,
        // so larger periodic checkpoints do not sacrifice resume reliability.
        await this.commitReceiveCheckpoint(file);
      } catch {
        // Keep the last durable checkpoint if the final flush itself fails.
      }
    }
    try { await this.receiveWriter?.close(); } catch { /* preserve the last committed checkpoint */ }
    this.receiveWriter = null;
    this.incoming = null;
  }

  private async discardIncoming() {
    const file = this.incoming;
    try { await this.receiveWriter?.abort(); } catch { /* best-effort cleanup */ }
    this.receiveWriter = null;
    this.incoming = null;
    if (file && this.receiveDirectory) {
      try { await this.receiveDirectory.removeEntry(file.storageName); } catch { /* best-effort cleanup */ }
      try { await this.receiveDirectory.removeEntry(file.checkpointName); } catch { /* best-effort cleanup */ }
    }
  }
  private async waitForBuffer() {
    const channel = this.channel;
    if (!channel) throw new Error("Data channel is not ready.");
    if (channel.bufferedAmount <= BUFFER_LIMIT) return;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        window.clearTimeout(timeout);
        channel.onbufferedamountlow = null;
        this.rejectBufferWait = null;
        if (error) reject(error);
        else resolve();
      };
      const timeout = window.setTimeout(() => finish(new Error("Transfer stalled while waiting for network buffer.")), 30_000);
      this.rejectBufferWait = (reason) => finish(reason);
      channel.onbufferedamountlow = () => finish();
    });
  }

  private markTransferReady() {
    this.sessionKeyReady = true;
    for (const waiter of this.transferReadyWaiters.splice(0)) waiter.resolve();
  }

  private waitForTransferReady(timeoutMs = 120_000): Promise<void> {
    if (this.sessionKeyReady && this.channel?.readyState === "open") return Promise.resolve();
    if (this.closed) return Promise.reject(new Error("Session was disconnected."));
    return new Promise<void>((resolve, reject) => {
      let finish: () => void = () => undefined;
      const timeout = window.setTimeout(() => {
        this.transferReadyWaiters = this.transferReadyWaiters.filter((waiter) => waiter.resolve !== finish);
        reject(new Error("No receiver connected in time. Keep the receiver page open and try again."));
      }, timeoutMs);
      finish = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      this.transferReadyWaiters.push({
        resolve: finish,
        reject: (error) => { window.clearTimeout(timeout); reject(error); }
      });
    });
  }

  async resumeFile(file: File, offer: ResumeOffer) {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open") throw new Error("Wait until the other device is connected.");
    const encryptionKey = this.options.encryptionKey;
    if (!encryptionKey) throw new Error("The secure transfer key has not been established.");
    if (file.name !== offer.name || file.size !== offer.size || (file.type || "application/octet-stream") !== offer.mimeType) {
      throw new Error("Selected file metadata does not match the interrupted transfer.");
    }
    if (offer.committedOffset > file.size || (offer.committedOffset !== file.size && offer.committedOffset % CHUNK_SIZE !== 0)) {
      throw new Error("Saved checkpoint offset is not a valid chunk boundary.");
    }
    this.options.onStatus("Verifying the original file against the saved checkpoint…");
    let hashChain = await computeHashChainPrefix(file, offer.committedOffset);
    if (toHex(hashChain) !== offer.hashChain) throw new Error("Selected file content does not match the saved checkpoint. Resume was refused.");
    if (this.pendingResume) throw new Error("A resume request is already in progress.");
    this.transferCancelled = false;
    this.options.onStatus("Source verified — requesting receiver checkpoint…");
    const ready = new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        if (this.pendingResume?.transferId === offer.transferId) this.pendingResume = null;
        reject(new Error("Receiver did not confirm the saved checkpoint."));
      }, 15_000);
      this.pendingResume = { transferId: offer.transferId, offset: offer.committedOffset, hashChain: offer.hashChain,
        resolve: () => { window.clearTimeout(timeout); resolve(); },
        reject: (error) => { window.clearTimeout(timeout); reject(error); } };
    });
    channel.send(JSON.stringify({ type: "resume-start", transferId: offer.transferId, name: offer.name,
      size: offer.size, mimeType: offer.mimeType, offset: offer.committedOffset, hashChain: offer.hashChain }));
    await ready;
    this.options.onStatus("Resuming verified transfer…");
    this.reportProgress({ fileName: file.name, sent: offer.committedOffset, total: file.size, direction: "sending" });
    for (let offset = offer.committedOffset; offset < file.size; offset += CHUNK_SIZE) {
      if (this.transferCancelled) throw new Error("Transfer cancelled.");
      await this.waitForBuffer();
      if (channel.readyState !== "open") throw new Error("Connection closed during resumed transfer.");
      const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
      hashChain = await updateHashChain(hashChain, chunk);
      const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_SIZE));
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, encryptionKey, chunk);
      const frame = new Uint8Array(GCM_IV_SIZE + encrypted.byteLength);
      frame.set(iv, 0); frame.set(new Uint8Array(encrypted), GCM_IV_SIZE);
      channel.send(frame.buffer);
      this.reportProgress({ fileName: file.name, sent: Math.min(offset + chunk.byteLength, file.size), total: file.size, direction: "sending" });
    }
    if (this.transferCancelled) throw new Error("Transfer cancelled.");
    channel.send(JSON.stringify({ type: "file-end", transferId: offer.transferId, sha256Chain: toHex(hashChain) }));
    this.reportProgress(null, false, "sending");
    this.options.onStatus("Resumed file sent — awaiting receiver verification");
  }

  private requestFileApproval(channel: RTCDataChannel, offer: IncomingFileOffer): Promise<boolean> {
    if (this.pendingFileOffer) return Promise.reject(new Error("Another file offer is already awaiting a response."));
    this.options.onStatus("Waiting for " + offer.name + " to be accepted by the receiver…");
    return new Promise<boolean>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        if (this.pendingFileOffer?.transferId === offer.transferId) this.pendingFileOffer = null;
        reject(new Error("The receiver did not respond to the file offer."));
      }, 120_000);
      this.pendingFileOffer = {
        transferId: offer.transferId,
        resolve: (accepted) => { window.clearTimeout(timeout); resolve(accepted); },
        reject: (error) => { window.clearTimeout(timeout); reject(error); }
      };
      try {
        if (channel.readyState !== "open") throw new Error("The receiver disconnected before the file offer was sent.");
        channel.send(JSON.stringify({ type: "file-offer", ...offer }));
      } catch (error) {
        this.pendingFileOffer = null;
        window.clearTimeout(timeout);
        reject(error instanceof Error ? error : new Error("Could not send the file offer."));
      }
    });
  }

  async sendFiles(files: File[], boardFileId?: string) {
    if (!files.length) throw new Error("Choose at least one file first.");
    this.transferCancelled = false;
    if (!this.sessionKeyReady || this.channel?.readyState !== "open") {
      this.options.onStatus("Waiting for receiver to join…");
      await this.waitForTransferReady();
    }
    const channel = this.channel;
    if (!channel || channel.readyState !== "open") throw new Error("The receiver disconnected before transfer started.");
    const encryptionKey = this.options.encryptionKey;
    if (!encryptionKey) throw new Error("The secure transfer key has not been established.");
    for (const file of files) {
      if (this.transferCancelled) throw new Error("Transfer cancelled.");
      let hashChain = new Uint8Array(32);
      const transferId = crypto.randomUUID();
      const accepted = await this.requestFileApproval(channel, {
        transferId, name: file.name, size: file.size, mimeType: file.type || "application/octet-stream",
        ...(boardFileId ? { fileId: boardFileId } : {})
      });
      if (!accepted) throw new Error("The receiver declined " + file.name + ".");
      channel.send(JSON.stringify({ type: "file-start", transferId, name: file.name, size: file.size, mimeType: file.type || "application/octet-stream", ...(boardFileId ? { fileId: boardFileId } : {}) }));
      this.reportProgress({ fileName: file.name, sent: 0, total: file.size, direction: "sending" });
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        if (this.transferCancelled) throw new Error("Transfer cancelled.");
        await this.waitForBuffer();
        if (this.transferCancelled) throw new Error("Transfer cancelled.");
        if (channel.readyState !== "open") throw new Error("Connection closed during transfer.");
        const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
        hashChain = await updateHashChain(hashChain, chunk);
        const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_SIZE));
        const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, encryptionKey, chunk);
        const frame = new Uint8Array(GCM_IV_SIZE + encrypted.byteLength);
        frame.set(iv, 0);
        frame.set(new Uint8Array(encrypted), GCM_IV_SIZE);
        channel.send(frame.buffer);
        this.reportProgress({ fileName: file.name, sent: Math.min(offset + chunk.byteLength, file.size), total: file.size, direction: "sending" });
      }
      if (this.transferCancelled) throw new Error("Transfer cancelled.");
      channel.send(JSON.stringify({ type: "file-end", transferId, sha256Chain: toHex(hashChain) }));
    }
    this.reportProgress(null, false, "sending");
    this.options.onStatus("All selected files sent");
  }

  sendControl(payload: Record<string, unknown>) {
    if (this.channel?.readyState !== "open") throw new Error("Peer data channel is not connected.");
    this.channel.send(JSON.stringify({ type: "board-control", payload }));
  }

  async requestBoardFile(fileId: string) {
    if (!UUID_PATTERN.test(fileId)) throw new Error("Invalid board file identifier.");
    await this.waitForTransferReady();
    this.sendControl({ type: "file-request", fileId });
  }

  cancelTransfer() {
    if (this.transferCancelled) return;
    this.transferCancelled = true;
    this.rejectBufferWait?.(new Error("Transfer cancelled."));
    this.pendingResume?.reject(new Error("Transfer cancelled."));
    this.pendingResume = null;
    this.pendingFileOffer?.reject(new Error("Transfer cancelled."));
    this.pendingFileOffer = null;
    if (this.channel?.readyState === "open") {
      this.channel.send(JSON.stringify({ type: "transfer-cancel" }));
    }
    void this.discardIncoming();
    this.reportProgress(null);
    this.options.onStatus("Transfer cancelled");
  }

  close() {
    this.closed = true;
    for (const waiter of this.transferReadyWaiters.splice(0)) waiter.reject(new Error("Session disconnected."));
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.transferCancelled = true;
    this.rejectBufferWait?.(new Error("Session disconnected."));
    this.pendingResume?.reject(new Error("Session disconnected."));
    this.pendingResume = null;
    this.pendingFileOffer?.reject(new Error("Session disconnected."));
    this.pendingFileOffer = null;
    void this.suspendIncoming();
    this.channel?.close();
    this.peer.close();
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.socket?.close();
  }
}

export function createRoomId() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

export function createReconnectToken() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}
