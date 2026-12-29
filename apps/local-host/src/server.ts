import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { isIPv4 } from "node:net";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { allowSignal, isValidPeerSignal } from "./protocol.js";

const PORT = Number(process.env.LOCAL_PORT ?? 4443);
const MAX_SIGNAL_BYTES = 48 * 1024;
const MAX_CONTROL_BYTES = 64 * 1024;
const HEARTBEAT_MS = 25_000;
const SESSION_IDLE_MS = 30 * 60_000;
const ALLOWED_ORIGINS = new Set(
  (process.env.LOCAL_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean)
);

if (ALLOWED_ORIGINS.size === 0) {
  throw new Error("Set LOCAL_ALLOWED_ORIGINS to the exact HTTPS website origins allowed to use this local host.");
}

type Client = { id: string; socket: WebSocket; name: string; kind: "host" | "participant"; alive: boolean; signalWindowStarted: number; signalCount: number };
type Pending = { client: Client; requestedAt: number };
type Session = {
  id: string;
  host: Client;
  joinToken: string;
  participants: Map<string, Client>;
  pending: Map<string, Pending>;
  touchedAt: number;
};
let session: Session | null = null;

function getLanAddresses() {
  const interfaces = networkInterfaces();
  const addresses: Array<{ interface: string; address: string }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || (entry.family !== "IPv4") || !isIPv4(entry.address)) continue;
      const octets = entry.address.split(".").map(Number);
      const isPrivate = octets[0] === 10 ||
        (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
        (octets[0] === 192 && octets[1] === 168) ||
        (octets[0] === 169 && octets[1] === 254);
      if (isPrivate) addresses.push({ interface: name, address: entry.address });
    }
  }
  return addresses;
}

function applyCors(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
}

const server = createServer((req, res) => {
  const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  if (pathname !== "/health") {
    res.writeHead(404, { "cache-control": "no-store" });
    res.end("Not found");
    return;
  }
  const origin = req.headers.origin;
  if (!origin || !ALLOWED_ORIGINS.has(origin)) {
    res.writeHead(403, { "cache-control": "no-store" });
    res.end("Origin not allowed");
    return;
  }
  applyCors(req, res);
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "access-control-allow-methods": "GET, OPTIONS" });
    res.end();
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, { allow: "GET, OPTIONS" });
    res.end("Method not allowed");
    return;
  }
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({
    status: "ok",
    service: "blitz-share-local-host",
    active: Boolean(session),
    port: PORT,
    addresses: getLanAddresses()
  }));
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CONTROL_BYTES, perMessageDeflate: false });
server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  if (req.url !== "/local-signal" || !origin || !ALLOWED_ORIGINS.has(origin)) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
});

function send(client: Client, data: Record<string, unknown>) {
  if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(data));
}
function token() { return randomBytes(32).toString("base64url"); }
function sameSecret(a: unknown, b: string) {
  if (typeof a !== "string") return false;
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function roster() {
  return session ? [...session.participants.values()].map(({ id, name }) => ({ id, name })) : [];
}
function notifyRoster() {
  if (!session) return;
  const peers = roster();
  send(session.host, { type: "roster", peers, pending: [...session.pending.values()].map(({ client, requestedAt }) => ({ id: client.id, name: client.name, requestedAt })) });
  for (const peer of session.participants.values()) send(peer, { type: "roster", peers: [{ id: session.host.id, name: session.host.name, kind: "host" }, ...peers.filter((p) => p.id !== peer.id)] });
}
function removeClient(client: Client) {
  if (!session) return;
  if (client.kind === "host" && session.host.id === client.id) {
    for (const peer of session.participants.values()) { send(peer, { type: "host-stopped" }); peer.socket.close(1001, "Local host stopped"); }
    for (const pending of session.pending.values()) pending.client.socket.close(1001, "Local host stopped");
    session = null;
    return;
  }
  session.pending.delete(client.id);
  session.participants.delete(client.id);
  for (const peer of session.participants.values()) send(peer, { type: "peer-left", peerId: client.id });
  if (session) { session.touchedAt = Date.now(); notifyRoster(); }
}

wss.on("connection", (socket) => {
  const client: Client = { id: randomUUID(), socket, name: "", kind: "participant", alive: true, signalWindowStarted: Date.now(), signalCount: 0 };
  const heartbeat = setInterval(() => {
    if (!client.alive) { socket.terminate(); return; }
    client.alive = false;
    socket.ping();
  }, HEARTBEAT_MS);
  socket.on("pong", () => { client.alive = true; });
  socket.on("message", (raw, binary) => {
    if (binary) { socket.close(1003, "Control channel accepts JSON only"); return; }
    let data: Record<string, unknown>;
    try { data = JSON.parse(raw.toString()) as Record<string, unknown>; }
    catch { socket.close(1007, "Invalid JSON"); return; }
    if (data.type === "host-start") {
      if (session) { socket.close(1013, "A local sharing host is already active"); return; }
      if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 48) { socket.close(1008, "Enter a valid host name"); return; }
      client.kind = "host";
      client.name = data.name.trim();
      session = { id: randomUUID(), host: client, joinToken: token(), participants: new Map(), pending: new Map(), touchedAt: Date.now() };
      send(client, { type: "host-ready", sessionId: session.id, hostPeerId: client.id, joinToken: session.joinToken });
      return;
    }
    if (data.type === "join") {
      if (!session) { send(client, { type: "join-error", message: "No local host is active at this address." }); return; }
      if (client.kind !== "participant" || session.pending.has(client.id) || session.participants.has(client.id)) {
        socket.close(1008, "This connection has already joined or requested access");
        return;
      }
      if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 48 || !sameSecret(data.joinToken, session.joinToken)) {
        socket.close(1008, "Invalid local join invitation");
        return;
      }
      client.name = data.name.trim();
      session.pending.set(client.id, { client, requestedAt: Date.now() });
      session.touchedAt = Date.now();
      send(client, { type: "join-pending", peerId: client.id });
      notifyRoster();
      return;
    }
    if (!session || client.kind !== "host" && !session.participants.has(client.id)) {
      socket.close(1008, "Not authorized in local session");
      return;
    }
    session.touchedAt = Date.now();
    if (data.type === "heartbeat") return;
    if (client.kind === "host" && data.type === "approve") {
      const peerId = data.peerId;
      if (typeof peerId !== "string") return;
      const pending = session.pending.get(peerId);
      if (!pending) return;
      session.pending.delete(peerId);
      session.participants.set(peerId, pending.client);
      send(pending.client, { type: "joined", peerId, peers: [{ id: session.host.id, name: session.host.name, kind: "host" }, ...roster().filter((p) => p.id !== peerId)] });
      for (const peer of session.participants.values()) if (peer.id !== peerId) send(peer, { type: "peer-joined", peer: { id: peerId, name: pending.client.name } });
      notifyRoster();
      return;
    }
    if (client.kind === "host" && data.type === "reject") {
      const peerId = data.peerId;
      if (typeof peerId === "string") {
        const pending = session.pending.get(peerId);
        if (pending) {
          session.pending.delete(peerId);
          send(pending.client, { type: "join-rejected" });
          pending.client.socket.close(1008, "Join request declined");
          notifyRoster();
        }
      }
      return;
    }
    if (data.type === "signal") {
      const targetId = data.targetId;
      const payload = data.payload;
      if (typeof targetId !== "string" || !payload || typeof payload !== "object" || Array.isArray(payload)) {
        socket.close(1007, "Invalid peer signal");
        return;
      }
      if (!isValidPeerSignal(payload)) { socket.close(1007, "Invalid peer signaling payload"); return; }
      if (!allowSignal(client)) { socket.close(1013, "Too many signaling messages; slow down"); return; }
      if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_SIGNAL_BYTES) { socket.close(1009, "Signal too large"); return; }
      const target = targetId === session.host.id ? session.host : session.participants.get(targetId);
      if (!target || target.id === client.id) { socket.close(1008, "Peer is not in this local session"); return; }
      send(target, { type: "signal", fromId: client.id, fromName: client.name, payload });
      return;
    }
    socket.close(1008, "Unsupported local control message");
  });
  socket.on("close", () => { clearInterval(heartbeat); removeClient(client); });
  socket.on("error", () => { clearInterval(heartbeat); removeClient(client); });
});

const cleanup = setInterval(() => {
  if (session && Date.now() - session.touchedAt > SESSION_IDLE_MS) {
    for (const peer of session.participants.values()) { send(peer, { type: "host-stopped" }); peer.socket.close(1001, "Local session expired"); }
    session.host.socket.close(1001, "Local session expired");
    session = null;
  }
}, 60_000);
cleanup.unref();

server.listen(PORT, "0.0.0.0", () => console.log(`Blitz Share Local Host listening on HTTP port ${PORT}`));
function shutdown() {
  clearInterval(cleanup);
  if (session) {
    for (const peer of session.participants.values()) peer.socket.close(1001, "Host shutting down");
    session.host.socket.close(1001, "Host shutting down");
    session = null;
  }
  server.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
