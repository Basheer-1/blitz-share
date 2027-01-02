"use client";

export type BoardPeer = {
  id: string;
  name: string;
  joinedAt: number;
  storageBytes: number;
};
export type BoardFileRecord = {
  id: string;
  name: string;
  size: number;
  mimeType: string;
  sha256: string;
  createdAt: number;
  createdBy: string;
  version: number;
  replicaPeerIds: string[];
  uploading?: boolean;
};
export type BoardTombstone = {
  fileId: string;
  version: number;
  deletedAt: number;
  deletedBy: string;
};
export type BoardEvent = Record<string, unknown>;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BOARD_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const ANONYMOUS_DROP_ID = "blitz-share-anonymous-drop";
export const ANONYMOUS_DROP_TOKEN = "anonymous-drop-key-000000000000000000000000";

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function randomToken() {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}
export function createBoardInvitation() {
  const boardId = toBase64Url(crypto.getRandomValues(new Uint8Array(24)));
  const boardToken = randomToken();
  return { boardId, boardToken };
}
export function getBoardInviteUrl(boardId: string, boardToken: string, currentUrl = window.location.href) {
  if (!BOARD_PATTERN.test(boardId) || !TOKEN_PATTERN.test(boardToken)) throw new Error("Invalid board invitation.");
  const url = new URL(currentUrl);
  url.search = "";
  url.hash = "";
  url.searchParams.set("board", boardId);
  url.hash = new URLSearchParams({ boardToken }).toString();
  return url.toString();
}
export function readBoardInvitation(url = window.location.href) {
  const parsed = new URL(url);
  const boardId = parsed.searchParams.get("board") ?? "";
  const boardToken = new URLSearchParams(parsed.hash.slice(1)).get("boardToken") ?? "";
  if (!BOARD_PATTERN.test(boardId) || !TOKEN_PATTERN.test(boardToken)) return null;
  return { boardId, boardToken };
}
export function getPersistentPeerId() {
  const key = "blitz-share:distributed-board-peer-id";
  let peerId = localStorage.getItem(key);
  if (!peerId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(peerId)) {
    peerId = crypto.randomUUID();
    localStorage.setItem(key, peerId);
  }
  return peerId;
}
function batchPayloads<T>(type: string, field: string, items: T[], maxItems = 100): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  for (const item of items) {
    const candidate = [...current, item];
    const payload = { type, [field]: candidate };
    const size = new TextEncoder().encode(JSON.stringify(payload)).byteLength;
    if (candidate.length > maxItems || size > 48 * 1024) {
      if (current.length === 0) throw new Error("A board metadata entry exceeds the signaling message limit.");
      batches.push(current);
      current = [item];
      const singleSize = new TextEncoder().encode(JSON.stringify({ type, [field]: current })).byteLength;
      if (singleSize > 48 * 1024) throw new Error("A board metadata entry exceeds the signaling message limit.");
    } else {
      current = candidate;
    }
  }
  if (current.length) batches.push(current);
  return batches;
}

function getBoardSignalingUrl() {
  const configured = process.env.NEXT_PUBLIC_SIGNALING_URL;
  if (!configured) throw new Error("Signaling server is not configured. Set NEXT_PUBLIC_SIGNALING_URL.");
  const url = new URL(configured);
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol !== "wss:" && url.protocol !== "ws:") throw new Error("Board signaling requires ws:// or wss://.");
  if (window.location.protocol === "https:" && url.protocol !== "wss:") {
    throw new Error("Secure pages require wss:// board signaling.");
  }
  url.pathname = url.pathname.replace(/\/$/, "").replace(/\/signal$/, "") + "/board-signal";
  url.search = "";
  url.hash = "";
  return url.toString();
}

let signalingWarmup: Promise<void> | null = null;
let signalingWarmAt = 0;

/** Wake and keep Render's free signaling instance warm before a user enters Local Wi-Fi. */
export function warmSignalingService(): Promise<void> {
  if (Date.now() - signalingWarmAt < 7 * 60_000) return Promise.resolve();
  if (signalingWarmup) return signalingWarmup;
  const configured = process.env.NEXT_PUBLIC_SIGNALING_URL;
  if (!configured) return Promise.reject(new Error("Signaling server is not configured."));
  const healthUrl = new URL(configured);
  if (healthUrl.protocol === "wss:") healthUrl.protocol = "https:";
  else if (healthUrl.protocol === "ws:") healthUrl.protocol = "http:";
  healthUrl.pathname = "/health";
  healthUrl.search = "";
  healthUrl.hash = "";
  signalingWarmup = fetch(healthUrl.toString(), { cache: "no-store", credentials: "omit", mode: "no-cors" })
    .then(() => {
      // no-cors avoids requiring a public CORS policy on the tiny health endpoint;
      // the completed opaque GET is enough to confirm the wake-up request was sent.
      signalingWarmAt = Date.now();
    })
    .finally(() => { signalingWarmup = null; });
  return signalingWarmup;
}

export class DistributedBoardClient {
  private socket: WebSocket | null = null;
  private heartbeatTimer: number | null = null;
  private closed = false;
  private joined = false;
  private pendingProbe: ((alive: boolean) => void) | null = null;
  private probePromise: Promise<boolean> | null = null;
  private uploadLockWaiter: { resolve: () => void; reject: (error: Error) => void; timeout: number; refs: number; promise: Promise<void> } | null = null;
  private uploadLockDepth = 0;

  constructor(
    private readonly options: {
      boardId: string;
      boardToken: string;
      dropMode?: boolean;
      name: string;
      onEvent: (event: BoardEvent) => void;
      onStatus: (status: string) => void;
      onError: (message: string) => void;
    }
  ) {}

  isConnected(): boolean {
    return this.joined && this.socket?.readyState === WebSocket.OPEN;
  }

  async connect(): Promise<void> {
    if (!this.options.dropMode && (!BOARD_PATTERN.test(this.options.boardId) || !TOKEN_PATTERN.test(this.options.boardToken))) {
      throw new Error("This board invitation is invalid.");
    }
    if (!this.options.dropMode && (!this.options.name.trim() || this.options.name.length > 48)) {
      throw new Error("Choose a display name up to 48 characters.");
    }

    // Render's free instance can sleep between visits. A single WebSocket attempt
    // may race the instance waking up, so retry transient connection failures.
    const delays = [750, 1_500, 3_000, 5_000];
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= delays.length; attempt += 1) {
      if (this.closed) throw new Error("Connection cancelled.");
      this.options.onStatus(
        attempt === 0
          ? "Connecting to local drop…"
          : `Waking local drop service · retry ${attempt}/${delays.length}…`
      );
      try {
        await this.connectOnce();
        return;
      } catch (cause) {
        lastError = cause instanceof Error ? cause : new Error("Could not connect to the local drop.");
        const message = lastError.message.toLowerCase();
        const permanent = message.includes("invalid") ||
          message.includes("reserved") ||
          message.includes("full") ||
          message.includes("policy") ||
          message.includes("identify this network");
        if (permanent || attempt === delays.length) break;
        await new Promise<void>((resolve) => window.setTimeout(resolve, delays[attempt]));
      }
    }
    throw lastError ?? new Error("Could not connect to the local drop.");
  }

  private connectOnce(): Promise<void> {
    const socket = new WebSocket(getBoardSignalingUrl());
    this.socket = socket;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.close();
          reject(new Error(this.options.dropMode ? "The local drop service did not respond in time." : "The board service did not respond in time."));
        }
      }, 8_000);
      socket.onopen = () => {
        // Join immediately. navigator.storage.estimate() can be slow or suspended
        // on mobile browsers, and must not sit in front of the connection handshake.
        socket.send(JSON.stringify({
          type: this.options.dropMode ? "join-drop" : "join-board",
          ...(this.options.dropMode ? {} : { boardId: this.options.boardId, boardToken: this.options.boardToken, name: this.options.name.trim() }),
          peerId: getPersistentPeerId(),
          storageBytes: 0
        }));
      };
      socket.onmessage = (message) => {
        let event: BoardEvent;
        try {
          const parsed: unknown = JSON.parse(String(message.data));
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid event");
          event = parsed as BoardEvent;
        } catch {
          this.options.onError("The board service sent an invalid event.");
          return;
        }
        if (event.type === "upload-lock-granted" && this.uploadLockWaiter) {
          window.clearTimeout(this.uploadLockWaiter.timeout);
          this.uploadLockDepth = 1;
          this.uploadLockWaiter.resolve();
          this.uploadLockWaiter = null;
        }
        if (event.type === "heartbeat-ack" && this.pendingProbe) {
          this.pendingProbe(true);
        }
        if (event.type === "board-joined") {
          this.joined = true;
          this.options.onStatus(this.options.dropMode ? "Connected to local drop" : "Connected to shared board");
          this.startHeartbeat();
          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            resolve();
          }
        }
        if (event.type === "error" || event.type === "file-rejected" || event.type === "replica-rejected") {
          this.options.onError(String(event.reason ?? event.message ?? "The board rejected an operation."));
        }
        this.options.onEvent(event);
      };
      socket.onerror = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          socket.close();
          reject(new Error(this.options.dropMode ? "Could not reach the local drop service." : "Could not reach the board signaling service."));
        }
      };
      socket.onclose = (event) => {
        if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        this.joined = false;
        this.pendingProbe?.(false);
        this.pendingProbe = null;
        this.uploadLockDepth = 0;
        if (this.uploadLockWaiter) {
          window.clearTimeout(this.uploadLockWaiter.timeout);
          this.uploadLockWaiter.reject(new Error("Connection closed while waiting for the upload queue."));
          this.uploadLockWaiter = null;
        }
        if (!this.closed) {
          const detail = event.reason ? `: ${event.reason}` : "";
          this.options.onStatus(`${this.options.dropMode ? "Local drop" : "Board"} connection closed (${event.code})${detail}`);
          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            reject(new Error(event.reason || "Board connection closed before joining."));
          }
        }
      };
    });
  }

  private startHeartbeat() {
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    // Mobile networks and browser WebViews can expire idle WebSockets quickly.
    // Keep the signaling channel active with a tiny, synchronous heartbeat;
    // storage estimation is deliberately excluded from this time-critical path.
    this.heartbeatTimer = window.setInterval(() => {
      const socket = this.socket;
      if (!this.joined || socket?.readyState !== WebSocket.OPEN) return;
      try {
        socket.send(JSON.stringify({ type: "heartbeat", storageBytes: 0 }));
      } catch {
        // The close handler and resume probe will recover a dropped connection.
      }
    }, 5_000);
  }

  private send(message: Record<string, unknown>) {
    if (!this.joined || this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error(this.options.dropMode ? "You are not connected to the local drop." : "You are not connected to the shared board.");
    }
    this.socket.send(JSON.stringify(message));
  }

  async verifyConnection(timeoutMs = 1_800): Promise<boolean> {
    if (!this.isConnected()) return false;
    if (this.probePromise) return this.probePromise;
    const socket = this.socket;
    const probe = new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (alive: boolean) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        if (this.pendingProbe === finish) this.pendingProbe = null;
        resolve(alive);
      };
      const timeout = window.setTimeout(() => finish(false), timeoutMs);
      this.pendingProbe = finish;
      try {
        socket?.send(JSON.stringify({ type: "heartbeat", storageBytes: 0 }));
      } catch {
        finish(false);
      }
    });
    this.probePromise = probe;
    try {
      return await probe;
    } finally {
      if (this.probePromise === probe) this.probePromise = null;
    }
  }

  activity() { this.send({ type: "activity" }); }
  acquireUploadLock(): Promise<void> {
    if (this.uploadLockDepth > 0) { this.uploadLockDepth += 1; return Promise.resolve(); }
    if (this.uploadLockWaiter) {
      this.uploadLockWaiter.refs += 1;
      return this.uploadLockWaiter.promise;
    }
    let resolvePromise!: () => void;
    let rejectPromise!: (error: Error) => void;
    const promise = new Promise<void>((resolve, reject) => { resolvePromise = resolve; rejectPromise = reject; });
    const timeout = window.setTimeout(() => {
      this.uploadLockWaiter = null;
      if (this.isConnected()) {
        try { this.send({ type: "upload-lock-release" }); } catch { /* The queue entry may already have expired. */ }
      }
      rejectPromise(new Error("Timed out while waiting for the shared upload queue."));
    }, 10 * 60_000);
    this.uploadLockWaiter = {
      resolve: () => { this.uploadLockDepth = this.uploadLockWaiter?.refs ?? 1; resolvePromise(); },
      reject: rejectPromise,
      timeout,
      refs: 1,
      promise
    };
    try { this.send({ type: "upload-lock-request" }); }
    catch (error) {
      window.clearTimeout(timeout);
      this.uploadLockWaiter = null;
      rejectPromise(error instanceof Error ? error : new Error("Could not join the upload queue."));
    }
    return promise;
  }
  releaseUploadLock() {
    if (this.uploadLockDepth > 1) { this.uploadLockDepth -= 1; return; }
    if (this.uploadLockDepth === 1) this.uploadLockDepth = 0;
    if (this.uploadLockWaiter) {
      window.clearTimeout(this.uploadLockWaiter.timeout);
      this.uploadLockWaiter.reject(new Error("Upload queue was released."));
      this.uploadLockWaiter = null;
    }
    if (this.isConnected()) this.send({ type: "upload-lock-release" });
  }
  restoreTombstones(tombstones: Array<{ fileId: string; version: number; deletedAt: number; deletedBy: string }>) {
    for (const batch of batchPayloads("restore-tombstones", "tombstones", tombstones, 200)) {
      this.send({ type: "restore-tombstones", tombstones: batch });
    }
  }
  restoreCatalogue(files: BoardFileRecord[]) {
    const entries = files.map(({ id, name, size, mimeType, sha256, createdAt, createdBy, version }) =>
      ({ id, name, size, mimeType, sha256, createdAt, createdBy, version }));
    for (const batch of batchPayloads("restore-catalogue", "files", entries)) {
      this.send({ type: "restore-catalogue", files: batch });
    }
  }
  publishFiles(files: Array<{ id: string; name: string; size: number; mimeType: string; sha256: string }>, uploading = false) {
    const entries = files.map((file) => ({
      fileId: file.id, name: file.name, size: file.size, mimeType: file.mimeType, sha256: file.sha256, uploading
    }));
    for (const batch of batchPayloads("publish-files", "files", entries)) {
      this.send({ type: "publish-files", files: batch });
    }
  }
  publishFile(file: { id: string; name: string; size: number; mimeType: string; sha256: string }) {
    this.publishFiles([file]);
  }
  syncReplicas(replicas: Array<{ fileId: string; available: boolean }>) {
    for (const batch of batchPayloads("replica-batch", "replicas", replicas)) {
      this.send({ type: "replica-batch", replicas: batch });
    }
  }
  advertiseReplica(fileId: string) { this.send({ type: "replica-ready", fileId }); }
  withdrawReplica(fileId: string) { this.send({ type: "replica-lost", fileId }); }
  cancelPendingUpload(fileId: string) { this.send({ type: "cancel-upload", fileId }); }
  reportReplicaFailure(fileId: string) { this.send({ type: "replica-failed", fileId }); }
  saveNotepad(text: string) { this.send({ type: "save-notepad", text }); }
  clearNotepad() { this.send({ type: "clear-notepad" }); }
  removeFile(fileId: string) { this.send({ type: "remove-file", fileId }); }
  requestConnection(targetPeerId: string) { this.send({ type: "connect-request", targetPeerId }); }
  signal(type: "offer" | "answer" | "ice", targetPeerId: string, payload: unknown) {
    this.send({ type, targetPeerId, payload });
  }
  close() {
    this.closed = true;
    this.joined = false;
    this.uploadLockDepth = 0;
    if (this.uploadLockWaiter) {
      window.clearTimeout(this.uploadLockWaiter.timeout);
      this.uploadLockWaiter.reject(new Error("Connection closed while waiting for the upload queue."));
      this.uploadLockWaiter = null;
    }
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.socket?.close(1000, "Board left");
    this.socket = null;
  }
}
