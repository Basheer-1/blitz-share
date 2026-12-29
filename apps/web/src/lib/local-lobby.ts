"use client";

export type LocalPeer = { id: string; name: string; kind?: "host" | "participant" };
export type LocalPending = { id: string; name: string; requestedAt: number };
export type LocalMessage = Record<string, unknown>;
export type LocalHostInfo = { port: number; addresses: Array<{ interface: string; address: string }> };

const DEFAULT_PORT = 4443;
export function isValidLocalHostAddress(address: string) {
  const octets = address.split(".");
  if (octets.length !== 4 || octets.some((part) => !/^[0-9]{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = octets.map(Number);
  if (address === "127.0.0.1") return true;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export async function discoverLocalHost(): Promise<LocalHostInfo> {
  if (!window.isSecureContext) {
    throw new Error("Open Blitz Share from its HTTPS website before connecting to your local host.");
  }
  const request = new Request(`http://127.0.0.1:${DEFAULT_PORT}/health`, {
    method: "GET",
    mode: "cors",
    cache: "no-store",
    targetAddressSpace: "loopback"
  } as RequestInit);
  let response: Response;
  try {
    response = await fetch(request);
  } catch {
    throw new Error("Could not reach the local helper. Start Blitz Share Local Host on this computer, then allow Local Network access when your browser asks.");
  }
  if (!response.ok) throw new Error(`Local helper returned HTTP ${response.status}.`);
  const data = await response.json() as Partial<LocalHostInfo> & { service?: string };
  if (data.service !== "blitz-share-local-host" || !Array.isArray(data.addresses)) {
    throw new Error("The service on this computer is not a compatible Blitz Share Local Host.");
  }
  const addresses = data.addresses.filter((item): item is { interface: string; address: string } =>
    Boolean(item && typeof item.interface === "string" && typeof item.address === "string" && isValidLocalHostAddress(item.address) && item.address !== "127.0.0.1")
  );
  if (addresses.length === 0) throw new Error("No private IPv4 Wi-Fi/LAN address was found. Check that this computer is connected to the same Wi-Fi.");
  return { port: Number(data.port) || DEFAULT_PORT, addresses };
}

export class LocalLobbyClient {
  private socket: WebSocket | null = null;
  private closed = false;
  private heartbeat: number | null = null;
  constructor(private readonly onMessage: (message: LocalMessage) => void, private readonly onStatus: (status: string) => void) {}

  private connect(hostAddress: string, port = DEFAULT_PORT): Promise<WebSocket> {
    if (!window.isSecureContext) {
      return Promise.reject(new Error("Local Wi-Fi mode must be opened from the HTTPS Blitz Share website."));
    }
    if (!isValidLocalHostAddress(hostAddress)) {
      return Promise.reject(new Error("The invitation does not contain a valid private LAN address."));
    }
    const socket = new WebSocket(`ws://${hostAddress}:${port}/local-signal`);
    this.socket = socket;
    return new Promise((resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(() => {
        socket.close();
        if (!settled) reject(new Error("The local host did not respond. Check the Wi-Fi, host address, firewall, and Local Network permission."));
        settled = true;
      }, 12_000);
      socket.onopen = () => {
        window.clearTimeout(timeout);
        settled = true;
        this.heartbeat = window.setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "heartbeat" }));
        }, 20_000);
        resolve(socket);
      };
      socket.onerror = () => {
        window.clearTimeout(timeout);
        if (!settled) reject(new Error("Could not reach the local host. Allow Local Network access for Blitz Share and check that both devices use the same Wi-Fi."));
        settled = true;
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

  async startHost(name: string, port = DEFAULT_PORT) {
    const socket = await this.connect("127.0.0.1", port);
    socket.send(JSON.stringify({ type: "host-start", name }));
    this.onStatus("Starting local sharing host…");
  }

  async join(name: string, joinToken: string, hostAddress: string, port = DEFAULT_PORT) {
    if (!/^[A-Za-z0-9_-]{32,64}$/.test(joinToken)) throw new Error("This local invitation link is invalid or incomplete.");
    const socket = await this.connect(hostAddress, port);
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
