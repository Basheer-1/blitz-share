"use client";

import { P2PSession, type IncomingFileOffer, type ReceivedFile, type TransferProgress, type ResumeOffer } from "@/lib/p2p";
import { getStoredBoardFile } from "@/lib/board-storage";
import { getPersistentPeerId, type DistributedBoardClient } from "@/lib/distributed-board";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// UUID ordering must be identical on every device regardless of UI locale.
function isInitiator(localPeerId: string, remotePeerId: string) {
  return localPeerId < remotePeerId;
}

async function derivePeerKey(boardToken: string, localPeerId: string, remotePeerId: string) {
  const base64 = boardToken.replace(/-/g, "+").replace(/_/g, "/") + "=";
  const raw = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  if (raw.byteLength !== 32) throw new Error("Board capability could not derive a secure peer key.");
  const material = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
  const peerPair = [localPeerId, remotePeerId].sort().join(":");
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new TextEncoder().encode(peerPair),
      info: new TextEncoder().encode("blitz-share-distributed-board-peer-v1")
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export class BoardPeerManager {
  private readonly localPeerId = getPersistentPeerId();
  private readonly sessions = new Map<string, P2PSession>();
  // Concurrent connect-request / offer / ICE events for a late joiner must share
  // one P2PSession while its peer key is being derived.
  private readonly sessionPromises = new Map<string, Promise<P2PSession>>();
  private readonly names = new Map<string, string>();
  private readonly initiated = new Set<string>();
  private readonly sourceFiles = new Map<string, File>();
  private readonly activeFileSends = new Set<string>();
  private sendQueue: Promise<void> = Promise.resolve();

  private enqueueSend<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.sendQueue.catch(() => undefined).then(operation);
    this.sendQueue = task.then(() => undefined, () => undefined);
    return task;
  }

  constructor(private readonly options: {
    boardId: string;
    boardToken: string;
    client: DistributedBoardClient;
    onStatus: (peerId: string, status: string) => void;
    onProgress: (peerId: string, progress: TransferProgress | null) => void;
    onResumeOffers?: (peerId: string, offers: ResumeOffer[]) => void;
    onReceived: (peerId: string, file: ReceivedFile) => void | Promise<void>;
    onFileUnavailable?: (peerId: string, fileId: string, reason: string) => void;
    onIncomingOffer: (peerId: string, offer: IncomingFileOffer) => Promise<boolean>;
    onError: (message: string) => void;
  }) {}

  private async ensureSession(peerId: string, peerName = "Board participant") {
    if (!UUID_PATTERN.test(peerId) || peerId === this.localPeerId) throw new Error("Invalid peer identifier.");
    this.names.set(peerId, peerName);
    const existing = this.sessions.get(peerId);
    if (existing && !existing.isFailed()) return existing;
    if (existing) {
      existing.close();
      this.sessions.delete(peerId);
      this.initiated.delete(peerId);
    }

    const pending = this.sessionPromises.get(peerId);
    if (pending) return pending;

    const creation = this.createSession(peerId, peerName);
    this.sessionPromises.set(peerId, creation);
    try {
      return await creation;
    } finally {
      if (this.sessionPromises.get(peerId) === creation) this.sessionPromises.delete(peerId);
    }
  }

  private async createSession(peerId: string, peerName: string): Promise<P2PSession> {
    const role = isInitiator(this.localPeerId, peerId) ? "sender" : "receiver";
    const encryptionKey = await derivePeerKey(this.options.boardToken, this.localPeerId, peerId);
    let session: P2PSession;
    session = new P2PSession({
      roomId: this.options.boardId,
      role,
      reconnectToken: this.options.boardToken,
      localOnly: true,
      bidirectional: true,
      signalTransport: {
        send: (message) => this.options.client.signal(message.type as "offer" | "answer" | "ice", peerId, message.payload)
      },
      encryptionKey,
      onStatus: (status) => this.options.onStatus(peerId, status),
      onProgress: (progress) => this.options.onProgress(peerId, progress),
      onError: this.options.onError,
      onReceived: (file) => this.options.onReceived(peerId, file),
      onIncomingOffer: (offer) => this.options.onIncomingOffer(peerId, offer),
      onControlMessage: async (message) => {
        if (message.type === "file-unavailable" && typeof message.fileId === "string" && UUID_PATTERN.test(message.fileId)) {
          this.options.onFileUnavailable?.(
            peerId,
            message.fileId,
            typeof message.reason === "string" ? message.reason : "The peer no longer has a verified copy."
          );
          return;
        }
        if (message.type !== "file-request" || typeof message.fileId !== "string" || !UUID_PATTERN.test(message.fileId)) {
          this.options.onError("Received an invalid shared-file request.");
          return;
        }
        const fileId = message.fileId;
        // A peer can emit duplicate requests when a user clicks Download while
        // background replication is already running. One ordered RTCDataChannel
        // must serve only one copy of a given board file at a time.
        const sendKey = `${peerId}:${fileId}`;
        if (this.activeFileSends.has(sendKey)) return;
        this.activeFileSends.add(sendKey);
        const task = this.enqueueSend(async () => {
          let sourceFile = this.sourceFiles.get(fileId);
          let sourceName = sourceFile?.name ?? "";
          if (!sourceFile) {
            try {
              const stored = await getStoredBoardFile(this.options.boardId, fileId);
              sourceFile = stored.file;
              sourceName = stored.record.name;
            } catch (error) {
              // Only withdraw a replica for a definitive missing/corrupt-file result.
              // Transient storage errors must not erase an otherwise valid replica.
              const permanentFailure =
                (error instanceof DOMException && error.name === "NotFoundError") ||
                (error instanceof Error && (
                  error.message === "Stored file metadata is invalid." ||
                  error.message === "Stored file metadata failed validation." ||
                  error.message === "Stored file size does not match its manifest." ||
                  error.message === "Stored file manifest failed integrity verification." ||
                  error.message === "Stored file failed integrity verification."
                ));
              if (permanentFailure) this.options.client.withdrawReplica(fileId);
              throw error;
            }
          }
          if (!sourceFile) {
            try {
              session.sendControl({
                type: "file-unavailable",
                fileId,
                reason: "This device no longer has a verified local copy."
              });
            } catch { /* The peer may already be disconnected. */ }
            throw new Error("This browser no longer has a verified local copy.");
          }
          // Serving an existing replica is not a new board upload. Do not
          // hold the board-wide publish lock while negotiating or streaming to
          // a downloader; a stalled peer must never block other devices' uploads.
          await session.sendFiles([sourceFile], fileId);
          this.options.onStatus(peerId, `Sent ${sourceName}`);
        });
        try {
          await task;
        } catch (error) {
          try {
            session.sendControl({
              type: "file-unavailable",
              fileId,
              reason: error instanceof Error ? error.message : "Could not serve this shared file."
            });
          } catch { /* The requester may already be disconnected. */ }
          this.options.onError(error instanceof Error ? error.message : "Could not serve this shared file.");
        } finally {
          this.activeFileSends.delete(sendKey);
        }
      },
      onResumeOffers: (offers) => this.options.onResumeOffers?.(peerId, offers)
    });
    this.sessions.set(peerId, session);
    this.options.onStatus(peerId, "Preparing direct connection");
    return session;
  }


  registerSourceFile(fileId: string, file: File) {
    if (!UUID_PATTERN.test(fileId)) throw new Error("Invalid shared file identifier.");
    this.sourceFiles.set(fileId, file);
  }

  forgetSourceFile(fileId: string) {
    this.sourceFiles.delete(fileId);
  }

  getSourceFile(fileId: string) {
    return this.sourceFiles.get(fileId);
  }

  notifyFileUnavailable(peerId: string, fileId: string, reason: string) {
    try {
      this.sessions.get(peerId)?.sendControl({ type: "file-unavailable", fileId, reason });
    } catch { /* The peer may already be disconnected. */ }
  }

  private async startOfferIfInitiator(peerId: string, session: P2PSession) {
    if (!isInitiator(this.localPeerId, peerId) || this.initiated.has(peerId)) return;
    this.initiated.add(peerId);
    try {
      await session.startLocalOffer();
    } catch (error) {
      this.initiated.delete(peerId);
      this.options.onError(error instanceof Error ? error.message : "Could not negotiate a direct LAN connection.");
    }
  }

  async connectToPeer(peerId: string, peerName?: string) {
    const session = await this.ensureSession(peerId, peerName);
    this.options.client.requestConnection(peerId);
    await this.startOfferIfInitiator(peerId, session);
  }

  handleBoardEvent(event: Record<string, unknown>) {
    if (event.type === "peer-left" && typeof event.peerId === "string") {
      this.closePeer(event.peerId);
      return;
    }
    if (event.type === "connect-request" && typeof event.fromPeerId === "string") {
      const peerId = event.fromPeerId;
      void this.ensureSession(peerId, this.names.get(peerId)).then((session) =>
        this.startOfferIfInitiator(peerId, session)
      ).catch((error) => this.options.onError(error instanceof Error ? error.message : "Could not connect to this peer."));
      return;
    }
    if ((event.type === "offer" || event.type === "answer" || event.type === "ice") &&
        typeof event.fromPeerId === "string") {
      const peerId = event.fromPeerId;
      void this.ensureSession(peerId, this.names.get(peerId)).then((session) => {
        session.receiveLocalSignal({ type: String(event.type), payload: event.payload });
      }).catch((error) => this.options.onError(error instanceof Error ? error.message : "Could not process peer signaling."));
    }
    if (event.type === "signal-failed") {
      this.options.onError("That participant is no longer online. Refresh the board and try again.");
    }
  }

  async requestFile(peerId: string, peerName: string, fileId: string) {
    const session = await this.ensureSession(peerId, peerName);
    this.options.client.requestConnection(peerId);
    await this.startOfferIfInitiator(peerId, session);
    await session.requestBoardFile(fileId);
  }

  resumeFile(peerId: string, peerName: string, file: File, offer: ResumeOffer) {
    return this.enqueueSend(async () => {
      const session = await this.ensureSession(peerId, peerName);
      this.options.client.requestConnection(peerId);
      await this.startOfferIfInitiator(peerId, session);
      // Resume is peer-to-peer replication, not a new shared-drop upload.
      await session.resumeFile(file, offer);
    });
  }

  sendFile(peerId: string, peerName: string, file: File, fileId: string) {
    return this.enqueueSend(async () => {
      const session = await this.ensureSession(peerId, peerName);
      this.options.client.requestConnection(peerId);
      await this.startOfferIfInitiator(peerId, session);
      // Keep the shared publish lock reserved for new uploads only.
      await session.sendFiles([file], fileId);
    });
  }

  closePeer(peerId: string) {
    this.sessions.get(peerId)?.close();
    this.sessions.delete(peerId);
    this.initiated.delete(peerId);
    this.names.delete(peerId);
    this.options.onProgress(peerId, null);
    this.options.onStatus(peerId, "Offline");
  }

  close() {
    for (const session of this.sessions.values()) session.close();
    this.sessions.clear();
    this.initiated.clear();
    this.names.clear();
  }
}
