import { createServer } from "node:https";
import { readFileSync, existsSync, createReadStream, statSync } from "node:fs";
import { resolve, extname, relative, sep } from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";

const PORT = Number(process.env.LOCAL_PORT ?? 4443);
const WEB_ROOT = resolve(process.env.LOCAL_WEB_ROOT ?? "../../web/out");
const KEY_PATH = process.env.LOCAL_TLS_KEY;
const CERT_PATH = process.env.LOCAL_TLS_CERT;
const MAX_SIGNAL_BYTES = 48 * 1024;
const MAX_CONTROL_BYTES = 64 * 1024;
const HEARTBEAT_MS = 25_000;
const SESSION_IDLE_MS = 30 * 60_000;
const SIGNAL_RATE_WINDOW_MS = 10_000;
const SIGNAL_RATE_LIMIT = 240;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

if (!KEY_PATH || !CERT_PATH || !existsSync(KEY_PATH) || !existsSync(CERT_PATH)) {
  throw new Error("Local Host requires LOCAL_TLS_KEY and LOCAL_TLS_CERT for a browser-trusted HTTPS origin. Plain HTTP is intentionally disabled.");
}
if (!existsSync(WEB_ROOT)) {
  throw new Error(`Static web export not found at ${WEB_ROOT}. Build the web app with the local export command first.`);
}

type Client = { id: string; socket: WebSocket; name: string; kind: "host" | "participant"; alive: boolean; signalWindowStarted: number; signalCount: number };
type Pending = { client: Client; requestedAt: number };
type Session = {
  id: string;
  host: Client;
  hostToken: string;
  joinToken: string;
  participants: Map<string, Client>;
  pending: Map<string, Pending>;
  touchedAt: number;
};
let session: Session | null = null;

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"
};

const server = createServer({
  key: readFileSync(KEY_PATH),
  cert: readFileSync(CERT_PATH),
  minVersion: "TLSv1.2"
}, (req, res) => {
  const pathname = new URL(req.url ?? "/", "https://localhost").pathname;
  if (pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ status: "ok", service: "blitz-share-local-host", active: Boolean(session) }));
    return;
  }
  let decodedPath: string;
  try { decodedPath = decodeURIComponent(pathname); } catch { res.writeHead(400); res.end("Bad request"); return; }
  const file = resolve(WEB_ROOT, `.${decodedPath}`);
  const relativePath = relative(WEB_ROOT, file);
  if (relativePath.startsWith(`..${sep}`) || relativePath === ".." || resolve(file) === resolve(WEB_ROOT, "..")) {
    res.writeHead(403); res.end("Forbidden"); return;
  }
  let selectedFile = file;
  if (existsSync(selectedFile) && statSync(selectedFile).isDirectory()) selectedFile = resolve(selectedFile, "index.html");
  if (!existsSync(selectedFile)) {
    const htmlVariant = resolve(WEB_ROOT, `.${decodedPath}.html`);
    if (existsSync(htmlVariant) && relative(WEB_ROOT, htmlVariant) !== "..") selectedFile = htmlVariant;
    else {
      const fallback = resolve(WEB_ROOT, "index.html");
      if (!existsSync(fallback)) { res.writeHead(404); res.end("Not found"); return; }
      selectedFile = fallback;
    }
  }
  res.writeHead(200, {
    "content-type": mime[extname(selectedFile)] ?? "application/octet-stream",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'self'; connect-src 'self' wss:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval';"
  });
  createReadStream(selectedFile).pipe(res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_CONTROL_BYTES, perMessageDeflate: false });
server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (req.url !== "/local-signal" || !origin || !host || origin !== `https://${host}`) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); return;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidPeerSignal(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || typeof value.kind !== "string") return false;
  if (value.kind === "init") return typeof value.sessionId === "string" && UUID_PATTERN.test(value.sessionId);
  if (value.kind !== "signal" || typeof value.sessionId !== "string" || !UUID_PATTERN.test(value.sessionId) ||
      !isRecord(value.message) || typeof value.message.type !== "string") return false;
  const message = value.message;
  if (message.type === "offer" || message.type === "answer") {
    return isRecord(message.payload) &&
      message.payload.type === message.type &&
      typeof message.payload.sdp === "string" &&
      message.payload.sdp.length > 0 && message.payload.sdp.length <= 32 * 1024;
  }
  if (message.type === "ice") {
    return isRecord(message.payload) &&
      typeof message.payload.candidate === "string" &&
      message.payload.candidate.length <= 4 * 1024;
  }
  return false;
}

function allowSignal(client: Client) {
  const now = Date.now();
  if (now - client.signalWindowStarted >= SIGNAL_RATE_WINDOW_MS) {
    client.signalWindowStarted = now;
    client.signalCount = 0;
  }
  client.signalCount += 1;
  return client.signalCount <= SIGNAL_RATE_LIMIT;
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
    client.alive = false; socket.ping();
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
      client.kind = "host"; client.name = data.name.trim();
      session = { id: randomUUID(), host: client, hostToken: token(), joinToken: token(), participants: new Map(), pending: new Map(), touchedAt: Date.now() };
      send(client, { type: "host-ready", sessionId: session.id, hostPeerId: client.id, hostToken: session.hostToken, joinToken: session.joinToken });
      return;
    }
    if (data.type === "join") {
      if (!session) { send(client, { type: "join-error", message: "No local host is active at this address." }); return; }
      if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 48 || !sameSecret(data.joinToken, session.joinToken)) {
        socket.close(1008, "Invalid local join invitation"); return;
      }
      client.name = data.name.trim();
      session.pending.set(client.id, { client, requestedAt: Date.now() });
      session.touchedAt = Date.now();
      send(client, { type: "join-pending", peerId: client.id });
      notifyRoster();
      return;
    }
    if (!session || client.kind !== "host" && !session.participants.has(client.id)) { socket.close(1008, "Not authorized in local session"); return; }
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
        if (pending) { session.pending.delete(peerId); send(pending.client, { type: "join-rejected" }); pending.client.socket.close(1008, "Join request declined"); notifyRoster(); }
      }
      return;
    }
    if (data.type === "signal") {
      const targetId = data.targetId;
      const payload = data.payload;
      if (typeof targetId !== "string" || !payload || typeof payload !== "object" || Array.isArray(payload)) {
        socket.close(1007, "Invalid peer signal"); return;
      }
      if (!isValidPeerSignal(payload)) { socket.close(1007, "Invalid peer signaling payload"); return; }
      if (!allowSignal(client)) { socket.close(1013, "Too many signaling messages; slow down"); return; }
      const serialized = JSON.stringify(payload);
      if (Buffer.byteLength(serialized, "utf8") > MAX_SIGNAL_BYTES) { socket.close(1009, "Signal too large"); return; }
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

server.listen(PORT, "0.0.0.0", () => console.log(`Blitz Share Local Host listening on HTTPS port ${PORT}`));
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
