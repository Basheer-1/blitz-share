"use client";

type Role = "sender" | "receiver";
type TransferProgress = { fileName: string; sent: number; total: number; direction: "sending" | "receiving" };
type ReceivedFile = { name: string; size: number; mimeType: string; blob: Blob };

type SessionOptions = {
  roomId: string;
  role: Role;
  signalingUrl: string;
  encryptionKey: CryptoKey;
  onStatus: (status: string) => void;
  onProgress: (progress: TransferProgress | null) => void;
  onReceived: (file: ReceivedFile) => void;
  onError: (message: string) => void;
};

const CHUNK_SIZE = 16 * 1024;
const BUFFER_LIMIT = 1024 * 1024;
const MAX_FILE_SIZE = 256 * 1024 * 1024;
const GCM_IV_SIZE = 12;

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

async function sha256Hex(data: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export class P2PSession {
  private socket: WebSocket;
  private peer: RTCPeerConnection;
  private channel: RTCDataChannel | null = null;
  private options: SessionOptions;
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private receiveParts: BlobPart[] = [];
  private incoming: { name: string; size: number; mimeType: string; sha256: string; received: number } | null = null;
  private dataQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(options: SessionOptions) {
    this.options = options;
    this.peer = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
    });

    this.peer.onicecandidate = (event) => {
      if (event.candidate) this.signal("ice", event.candidate.toJSON());
    };
    this.peer.onconnectionstatechange = () => {
      const state = this.peer.connectionState;
      this.options.onStatus(state === "connected" ? "Peer connected" : `Connection: ${state}`);
      if (state === "failed") this.options.onError("Direct connection failed. This network may require a TURN relay.");
    };
    this.peer.ondatachannel = (event) => this.attachChannel(event.channel);

    this.socket = new WebSocket(options.signalingUrl);
    this.socket.onopen = () => {
      this.options.onStatus("Joining secure signaling room…");
      this.socket.send(JSON.stringify({ type: "join", roomId: options.roomId }));
    };
    this.socket.onmessage = (event) => {
      void this.handleSignal(event.data);
    };
    this.socket.onerror = () => this.options.onError("Could not reach the signaling server. Check its URL and availability.");
    this.socket.onclose = () => {
      if (!this.closed) this.options.onStatus("Signaling connection closed");
    };
  }

  private signal(type: "offer" | "answer" | "ice", payload: unknown) {
    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type, payload }));
    }
  }

  private async handleSignal(raw: string) {
    try {
      const message = JSON.parse(raw) as { type: string; peerCount?: number; payload?: RTCSessionDescriptionInit | RTCIceCandidateInit };
      if (message.type === "joined") {
        this.options.onStatus(message.peerCount === 1 ? "Waiting for receiver to join…" : "Joined room. Connecting…");
        return;
      }
      if (message.type === "peer-joined" && this.options.role === "sender") {
        this.options.onStatus("Receiver joined. Negotiating connection…");
        this.channel = this.peer.createDataChannel("blitz-transfer", { ordered: true });
        this.attachChannel(this.channel);
        const offer = await this.peer.createOffer();
        await this.peer.setLocalDescription(offer);
        this.signal("offer", offer);
        return;
      }
      if (message.type === "offer" && message.payload && this.options.role === "receiver") {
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

  private attachChannel(channel: RTCDataChannel) {
    this.channel = channel;
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = BUFFER_LIMIT / 2;
    channel.onopen = () => this.options.onStatus("Connected — ready to transfer");
    channel.onclose = () => this.options.onStatus("Transfer channel closed");
    channel.onerror = () => this.options.onError("The peer-to-peer data channel reported an error.");
    channel.onmessage = (event) => {
      this.dataQueue = this.dataQueue
        .then(() => this.handleData(event.data))
        .catch(() => {
          this.incoming = null;
          this.receiveParts = [];
          this.options.onProgress(null);
          this.options.onError("Could not decrypt incoming data. The transfer was discarded.");
        });
    };
  }

  private async handleData(data: string | ArrayBuffer) {
    if (typeof data === "string") {
      try {
        const message = JSON.parse(data) as { type: string; name?: string; size?: number; mimeType?: string; sha256?: string };
        if (message.type === "file-start" && typeof message.name === "string" &&
            Number.isSafeInteger(message.size) && (message.size ?? -1) >= 0 &&
            typeof message.sha256 === "string" && /^[a-f0-9]{64}$/.test(message.sha256)) {
          if ((message.size ?? Infinity) > MAX_FILE_SIZE) {
            this.options.onError("This early version supports files up to 256 MiB.");
            this.incoming = null;
            this.receiveParts = [];
            return;
          }
          this.incoming = {
            name: message.name,
            size: message.size as number,
            mimeType: typeof message.mimeType === "string" ? message.mimeType : "application/octet-stream",
            sha256: message.sha256,
            received: 0
          };
          this.receiveParts = [];
          this.options.onProgress({ fileName: this.incoming.name, sent: 0, total: this.incoming.size, direction: "receiving" });
        } else if (message.type === "file-end" && this.incoming) {
          const file = this.incoming;
          const blob = new Blob(this.receiveParts, { type: file.mimeType });
          if (blob.size !== file.size) {
            this.options.onProgress(null);
            this.options.onError("Received file size did not match the sender's metadata.");
          } else {
            const actualHash = await sha256Hex(await blob.arrayBuffer());
            if (actualHash !== file.sha256) {
              this.options.onProgress(null);
              this.options.onError(`Integrity check failed for ${file.name}. The file was discarded.`);
            } else {
              this.options.onReceived({ name: file.name, size: file.size, mimeType: file.mimeType, blob });
              this.options.onProgress(null);
              this.options.onStatus(`Received and verified ${file.name}`);
            }
          }
          this.incoming = null;
          this.receiveParts = [];
        } else {
          this.options.onError("Received an invalid transfer message.");
        }
      } catch {
        this.options.onError("Received an invalid transfer message.");
      }
      return;
    }

    if (!this.incoming) return;
    if (data.byteLength <= GCM_IV_SIZE + 16) throw new Error("Encrypted chunk is too small.");
    const iv = data.slice(0, GCM_IV_SIZE);
    const ciphertext = data.slice(GCM_IV_SIZE);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, this.options.encryptionKey, ciphertext);
    if (this.incoming.received + plaintext.byteLength > this.incoming.size) {
      this.options.onError("Received more data than the announced file size. Transfer discarded.");
      this.incoming = null;
      this.receiveParts = [];
      return;
    }
    this.receiveParts.push(plaintext);
    this.incoming.received += plaintext.byteLength;
    this.options.onProgress({
      fileName: this.incoming.name,
      sent: Math.min(this.incoming.received, this.incoming.size),
      total: this.incoming.size,
      direction: "receiving"
    });
  }

  private async waitForBuffer() {
    const channel = this.channel;
    if (!channel) throw new Error("Data channel is not ready.");
    if (channel.bufferedAmount <= BUFFER_LIMIT) return;
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("Transfer stalled while waiting for network buffer.")), 30_000);
      channel.onbufferedamountlow = () => {
        window.clearTimeout(timeout);
        channel.onbufferedamountlow = null;
        resolve();
      };
    });
  }

  async sendFiles(files: File[]) {
    const channel = this.channel;
    if (!channel || channel.readyState !== "open") throw new Error("Wait until the other device is connected.");
    for (const file of files) {
      if (file.size > MAX_FILE_SIZE) throw new Error("This early version supports files up to 256 MiB. Streaming larger files is planned.");
      const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      channel.send(JSON.stringify({ type: "file-start", name: file.name, size: file.size, mimeType: file.type || "application/octet-stream", sha256 }));
      this.options.onProgress({ fileName: file.name, sent: 0, total: file.size, direction: "sending" });
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        await this.waitForBuffer();
        if (channel.readyState !== "open") throw new Error("Connection closed during transfer.");
        const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
        const iv = crypto.getRandomValues(new Uint8Array(GCM_IV_SIZE));
        const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.options.encryptionKey, chunk);
        const frame = new Uint8Array(GCM_IV_SIZE + encrypted.byteLength);
        frame.set(iv, 0);
        frame.set(new Uint8Array(encrypted), GCM_IV_SIZE);
        channel.send(frame.buffer);
        this.options.onProgress({ fileName: file.name, sent: Math.min(offset + chunk.byteLength, file.size), total: file.size, direction: "sending" });
      }
      channel.send(JSON.stringify({ type: "file-end" }));
    }
    this.options.onProgress(null);
    this.options.onStatus("All selected files sent");
  }

  close() {
    this.closed = true;
    this.channel?.close();
    this.peer.close();
    this.socket.close();
  }
}

export function createRoomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
