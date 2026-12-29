"use client";

export type LocalPeer = { id: string; name: string; kind?: "host" | "participant" };
export type LocalPending = { id: string; name: string; requestedAt: number };
export type LocalMessage = Record<string, unknown>;

export class LocalLobbyClient {
  private socket: WebSocket | null = null;
  private closed = false;
  private heartbeat: number | null = null;
  constructor(private readonly onMessage: (message: LocalMessage) => void, private readonly onStatus: (status: string) => void) {}

  private connect(): Promise<WebSocket> {
    if (window.location.protocol !== "https:") {
      return Promise.reject(new Error("Local Wi-Fi mode requires a trusted HTTPS local website. Plain HTTP is not supported."));
    }
    const url = new URL("/local-signal", window.location.href);
    url.protocol = "wss:";
    const socket = new WebSocket(url.toString());
    this.socket = socket;
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        socket.close();
        reject(new Error("Local host did not respond. Check that you opened the local host URL on the same Wi-Fi."));
      }, 12_000);
      socket.onopen = () => {
        window.clearTimeout(timeout);
        this.heartbeat = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "heartbeat" }));
        }, 20_000);
        resolve(socket);
      };
      socket.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("Could not reach the local host. Check the Wi-Fi connection and local HTTPS certificate."));
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as LocalMessage;
          this.onMessage(message);
        } catch {
          this.onStatus("Received an invalid local control message.");
        }
      };
      socket.onclose = (event) => {
        if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
        this.heartbeat = null;
        if (!this.closed) this.onStatus(event.reason || `Local connection closed (${event.code}).`);
      };
    });
  }

  async startHost(name: string) {
    const socket = await this.connect();
    socket.send(JSON.stringify({ type: "host-start", name }));
    this.onStatus("Starting local sharing host…");
  }

  async join(name: string, joinToken: string) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(joinToken)) throw new Error("This local invitation link is invalid or incomplete.");
    const socket = await this.connect();
    socket.send(JSON.stringify({ type: "join", name, joinToken }));
    this.onStatus("Requesting to join the local host…");
  }

  approve(peerId: string) { this.send({ type: "approve", peerId }); }
  reject(peerId: string) { this.send({ type: "reject", peerId }); }
  signal(targetId: string, payload: Record<string, unknown>) { this.send({ type: "signal", targetId, payload }); }

  private send(message: LocalMessage) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new Error("Local host connection is not open.");
    this.socket.send(JSON.stringify(message));
  }

  close() {
    this.closed = true;
    if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.socket?.close(1000, "User disconnected");
    this.socket = null;
  }
}
