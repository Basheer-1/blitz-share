"use client";

import {
  createTransferKey,
  P2PSession,
  type ReceivedFile,
  type IncomingFileOffer,
  type ResumeOffer,
  type TransferProgress
} from "@/lib/p2p";
import type { LocalLobbyClient } from "@/lib/local-lobby";

export type LocalTransferSessionView = {
  id: string;
  peerId: string;
  peerName: string;
  role: "sender" | "receiver";
  status: string;
  progress: TransferProgress | null;
  resumeOffers: ResumeOffer[];
};

type SessionRecord = {
  view: LocalTransferSessionView;
  p2p: P2PSession;
};

type LocalSignalEnvelope =
  | { kind: "init"; sessionId: string }
  | { kind: "signal"; sessionId: string; message: { type: string; payload?: unknown } };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class LocalTransferManager {
  private sessions = new Map<string, SessionRecord>();

  constructor(
    private readonly lobby: LocalLobbyClient,
    private readonly onChange: (sessions: LocalTransferSessionView[]) => void,
    private readonly onReceived: (file: ReceivedFile, session: LocalTransferSessionView) => void,
    private readonly onError: (message: string) => void,
    private readonly onIncomingOffer: (offer: IncomingFileOffer, session: LocalTransferSessionView) => Promise<boolean>
  ) {}

  private publish() {
    this.onChange([...this.sessions.values()].map((record) => ({ ...record.view })));
  }

  private createSession(peerId: string, peerName: string, role: "sender" | "receiver", sessionId: string, key?: Awaited<ReturnType<typeof createTransferKey>>) {
    const view: LocalTransferSessionView = {
      id: sessionId,
      peerId,
      peerName,
      role,
      status: role === "sender" ? "Preparing direct connection…" : "Waiting for sender offer…",
      progress: null,
      resumeOffers: []
    };
    const p2p = new P2PSession({
      roomId: sessionId,
      role,
      reconnectToken: crypto.randomUUID(),
      localOnly: true,
      signalTransport: {
        send: (message) => this.lobby.signal(peerId, {
          kind: "signal",
          sessionId,
          message
        })
      },
      encryptionKey: key?.encryptionKey ?? null,
      ...(key ? { transferKeyValue: key.fragmentValue } : {}),
      onStatus: (status) => {
        view.status = status;
        this.publish();
      },
      onProgress: (progress) => {
        view.progress = progress;
        this.publish();
      },
      onReceived: (file) => this.onReceived(file, { ...view }),
      onIncomingOffer: (offer) => this.onIncomingOffer(offer, { ...view }),
      onResumeOffers: (offers) => { view.resumeOffers = offers; this.publish(); },
      onError: (message) => this.onError(message)
    });
    this.sessions.set(sessionId, { view, p2p });
    this.publish();
    return p2p;
  }

  async startSend(peerId: string, peerName: string) {
    if (!peerId || peerId === "undefined") throw new Error("Choose a connected device first.");
    if ([...this.sessions.values()].some((record) => record.view.peerId === peerId && record.view.role === "sender")) {
      throw new Error("A direct session with this device already exists. Reuse that connection or disconnect first.");
    }
    const sessionId = crypto.randomUUID();
    const key = await createTransferKey();
    const p2p = this.createSession(peerId, peerName, "sender", sessionId, key);
    try {
      this.lobby.signal(peerId, { kind: "init", sessionId });
      await p2p.startLocalOffer();
      return sessionId;
    } catch (error) {
      this.sessions.get(sessionId)?.p2p.close();
      this.sessions.delete(sessionId);
      this.publish();
      throw error;
    }
  }

  async sendFiles(sessionId: string, files: File[]) {
    const record = this.sessions.get(sessionId);
    if (!record || record.view.role !== "sender") throw new Error("This direct session is not ready to send files.");
    await record.p2p.sendFiles(files);
  }

  async resumeFile(sessionId: string, file: File, offer: ResumeOffer) {
    const record = this.sessions.get(sessionId);
    if (!record || record.view.role !== "sender") throw new Error("This direct session is not ready to resume files.");
    await record.p2p.resumeFile(file, offer);
  }

  handleSignal(fromId: string, fromName: string, payload: unknown) {
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
    const envelope = payload as { kind?: string; sessionId?: string; message?: { type: string; payload?: unknown } };
    if (envelope.kind === "init" && typeof envelope.sessionId === "string" && UUID_PATTERN.test(envelope.sessionId)) {
      if (this.sessions.has(envelope.sessionId) ||
          [...this.sessions.values()].some((record) => record.view.peerId === fromId && record.view.role === "receiver")) return;
      this.createSession(fromId, fromName, "receiver", envelope.sessionId);
      return;
    }
    if (envelope.kind === "signal" && typeof envelope.sessionId === "string" &&
        UUID_PATTERN.test(envelope.sessionId) && envelope.message && typeof envelope.message === "object") {
      const record = this.sessions.get(envelope.sessionId);
      if (!record || record.view.peerId !== fromId) return;
      record.p2p.receiveLocalSignal(envelope.message);
    }
  }

  closePeer(peerId: string) {
    for (const [id, record] of this.sessions) {
      if (record.view.peerId === peerId) {
        record.p2p.close();
        this.sessions.delete(id);
      }
    }
    this.publish();
  }

  close() {
    for (const record of this.sessions.values()) record.p2p.close();
    this.sessions.clear();
    this.publish();
  }
}
