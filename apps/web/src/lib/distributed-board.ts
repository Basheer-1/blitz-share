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

export class DistributedBoardClient {
  private socket: WebSocket | null = null;
  private heartbeatTimer: number | null = null;
  private closed = false;
  private joined = false;

  constructor(
    private readonly options: {
      boardId: string;
      boardToken: string;
      name: string;
      onEvent: (event: BoardEvent) => void;
      onStatus: (status: string) => void;
      onError: (message: string) => void;
    }
  ) {}

  connect(): Promise<void> {
    if (!BOARD_PATTERN.test(this.options.boardId) || !TOKEN_PATTERN.test(this.options.boardToken)) {
      return Promise.reject(new Error("This board invitation is invalid."));
    }
    if (!this.options.name.trim() || this.options.name.length > 48) {
      return Promise.reject(new Error("Choose a display name up to 48 characters."));
    }
    const socket = new WebSocket(getBoardSignalingUrl());
    this.socket = socket;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.close();
          reject(new Error("The board service did not respond in time."));
        }
      }, 15_000);
      socket.onopen = () => {
        void navigator.storage.estimate().then((estimate) => {
          if (socket.readyState !== WebSocket.OPEN) return;
          socket.send(JSON.stringify({
            type: "join-board",
            boardId: this.options.boardId,
            boardToken: this.options.boardToken,
            peerId: getPersistentPeerId(),
            name: this.options.name.trim(),
            storageBytes: Math.max(0, Math.floor((estimate.quota ?? 0) - (estimate.usage ?? 0)))
          }));
        }).catch(() => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({
              type: "join-board", boardId: this.options.boardId,
              boardToken: this.options.boardToken, peerId: getPersistentPeerId(),
              name: this.options.name.trim(), storageBytes: 0
            }));
          }
        });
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
        if (event.type === "board-joined") {
          this.joined = true;
          this.options.onStatus("Connected to shared board");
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
        const error = new Error("Could not reach the board signaling service.");
        this.options.onError(error.message);
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(error);
        }
      };
      socket.onclose = (event) => {
        if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
        this.joined = false;
        if (!this.closed) {
          const detail = event.reason ? `: ${event.reason}` : "";
          this.options.onStatus(`Board connection closed (${event.code})${detail}`);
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
    this.heartbeatTimer = window.setInterval(() => {
      if (!this.joined || this.socket?.readyState !== WebSocket.OPEN) return;
      void navigator.storage.estimate().then((estimate) => {
        if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({
          type: "heartbeat",
          storageBytes: Math.max(0, Math.floor((estimate.quota ?? 0) - (estimate.usage ?? 0)))
        }));
      }).catch(() => {
        if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "heartbeat", storageBytes: 0 }));
      });
    }, 20_000);
  }

  private send(message: Record<string, unknown>) {
    if (!this.joined || this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error("You are not connected to the shared board.");
    }
    this.socket.send(JSON.stringify(message));
  }

  restoreTombstones(tombstones: Array<{ fileId: string; version: number; deletedAt: number; deletedBy: string }>) {
    for (let offset = 0; offset < tombstones.length; offset += 200) {
      this.send({ type: "restore-tombstones", tombstones: tombstones.slice(offset, offset + 200) });
    }
  }
  restoreCatalogue(files: BoardFileRecord[]) {
    for (let offset = 0; offset < files.length; offset += 100) {
      const batch = files.slice(offset, offset + 100).map(({ id, name, size, mimeType, sha256, createdAt, createdBy, version }) =>
        ({ id, name, size, mimeType, sha256, createdAt, createdBy, version }));
      this.send({ type: "restore-catalogue", files: batch });
    }
  }
  publishFiles(files: Array<{ id: string; name: string; size: number; mimeType: string; sha256: string }>) {
    for (let offset = 0; offset < files.length; offset += 100) {
      const batch = files.slice(offset, offset + 100).map((file) => ({
        fileId: file.id, name: file.name, size: file.size, mimeType: file.mimeType, sha256: file.sha256
      }));
      this.send({ type: "publish-files", files: batch });
    }
  }
  publishFile(file: { id: string; name: string; size: number; mimeType: string; sha256: string }) {
    this.publishFiles([file]);
  }
  syncReplicas(replicas: Array<{ fileId: string; available: boolean }>) {
    for (let offset = 0; offset < replicas.length; offset += 100) {
      this.send({ type: "replica-batch", replicas: replicas.slice(offset, offset + 100) });
    }
  }
  advertiseReplica(fileId: string) { this.send({ type: "replica-ready", fileId }); }
  withdrawReplica(fileId: string) { this.send({ type: "replica-lost", fileId }); }
  removeFile(fileId: string) { this.send({ type: "remove-file", fileId }); }
  requestConnection(targetPeerId: string) { this.send({ type: "connect-request", targetPeerId }); }
  signal(type: "offer" | "answer" | "ice", targetPeerId: string, payload: unknown) {
    this.send({ type, targetPeerId, payload });
  }
  close() {
    this.closed = true;
    this.joined = false;
    if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
    this.socket?.close(1000, "Board left");
    this.socket = null;
  }
}
