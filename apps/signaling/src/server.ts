import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import { attachBoardSignaling } from "./board-server.js";

const PORT = Number(process.env.PORT ?? 4000);
const MAX_PAYLOAD = 64 * 1024;
const ROOM_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const MAX_ROOMS = 500;
const MAX_PEERS_PER_ROOM = 2;
const ROOM_TTL_MS = 15 * 60 * 1000;
const JOIN_TIMEOUT_MS = 30_000;
const RECONNECT_GRACE_MS = 5 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const allowedOrigins = new Set((process.env.ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean));
type Role = "sender" | "receiver";
type Peer = { id: string; socket: WebSocket; joinedAt: number; role: Role };
type Reservation = { tokenHash: string; disconnectedAt: number | null };
type Room = { peers: Map<string, Peer>; reservations: Map<Role, Reservation>; createdAt: number; touchedAt: number };
const rooms = new Map<string, Room>();

const httpServer = createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    response.end(JSON.stringify({ status: "ok", service: "blitz-share-signaling", boardProtocol: 1 }));
    return;
  }
  response.writeHead(404);
  response.end("Not found");
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
const boardWss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD, perMessageDeflate: false });
attachBoardSignaling(boardWss);

httpServer.on("upgrade", (request, socket, head) => {
  const origin = request.headers.origin;
  if ((process.env.NODE_ENV === "production" && (!origin || !allowedOrigins.has(origin))) ||
      (allowedOrigins.size > 0 && (!origin || !allowedOrigins.has(origin)))) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  if (request.url === "/signal") {
    wss.handleUpgrade(request, socket, head, (websocket) => wss.emit("connection", websocket, request));
    return;
  }
  if (request.url === "/board-signal") {
    boardWss.handleUpgrade(request, socket, head, (websocket) => boardWss.emit("connection", websocket, request));
    return;
  }
  socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
  socket.destroy();
});

function send(peer: Peer, payload: Record<string, unknown>) {
  if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(JSON.stringify(payload));
}
function leave(peer: Peer, roomId?: string) {
  if (!roomId) return;
  const room = rooms.get(roomId);
  if (!room) return;
  room.peers.delete(peer.id);
  const reservation = room.reservations.get(peer.role);
  if (reservation) reservation.disconnectedAt = Date.now();
  room.touchedAt = Date.now();
  for (const other of room.peers.values()) send(other, { type: "peer-left" });
}

wss.on("connection", (socket) => {
  const peer: Peer = { id: randomUUID(), socket, joinedAt: Date.now(), role: "sender" };
  let currentRoom: string | undefined;
  const joinTimeout = setTimeout(() => socket.close(1008, "Join timeout"), JOIN_TIMEOUT_MS);
  let messageCount = 0;
  let windowStarted = Date.now();

  socket.on("message", (raw, isBinary) => {
    const now = Date.now();
    if (now - windowStarted > 10_000) { windowStarted = now; messageCount = 0; }
    messageCount += 1;
    if (messageCount > 80 || isBinary) { socket.close(1008, "Rate or message policy exceeded"); return; }
    let data: Record<string, unknown>;
    try { data = JSON.parse(raw.toString()) as Record<string, unknown>; }
    catch { socket.close(1007, "Invalid JSON"); return; }

    if (data.type === "join") {
      if (currentRoom) { socket.close(1008, "Already joined a room"); return; }
      const roomId = data.roomId;
      const role = data.role;
      const reconnectToken = data.reconnectToken;
      if (typeof roomId !== "string" || !ROOM_PATTERN.test(roomId) ||
          (role !== "sender" && role !== "receiver") || typeof reconnectToken !== "string" || !TOKEN_PATTERN.test(reconnectToken)) {
        socket.close(1008, "Invalid room ID"); return;
      }
      let room = rooms.get(roomId);
      if (!room) {
        if (rooms.size >= MAX_ROOMS) { socket.close(1013, "Server busy"); return; }
        room = { peers: new Map(), reservations: new Map(), createdAt: now, touchedAt: now };
        rooms.set(roomId, room);
      }
      const roleKey = role as Role;
      const tokenHash = createHash("sha256").update(reconnectToken).digest("hex");
      const reservation = room.reservations.get(roleKey);
      if (reservation && reservation.tokenHash !== tokenHash) { socket.close(1008, "Room role is reserved"); return; }
      if (roleKey === "sender" && data.receiverReconnectToken !== undefined) {
        const receiverToken = data.receiverReconnectToken;
        if (typeof receiverToken !== "string" || !TOKEN_PATTERN.test(receiverToken)) {
          socket.close(1008, "Invalid receiver invitation capability"); return;
        }
        const receiverHash = createHash("sha256").update(receiverToken).digest("hex");
        const receiverReservation = room.reservations.get("receiver");
        if (receiverReservation && receiverReservation.tokenHash !== receiverHash) {
          socket.close(1008, "Receiver invitation does not match room"); return;
        }
        if (!receiverReservation) room.reservations.set("receiver", { tokenHash: receiverHash, disconnectedAt: null });
      } else if (roleKey === "receiver" && !reservation && !room.reservations.has("sender")) {
        socket.close(1008, "Create the room on the sender first"); return;
      }
      if (reservation?.disconnectedAt !== null && reservation?.disconnectedAt !== undefined && now - reservation.disconnectedAt > RECONNECT_GRACE_MS) {
        socket.close(1008, "Reconnect window expired"); return;
      }
      if ([...room.peers.values()].some((existing) => existing.role === roleKey)) { socket.close(1008, "This role is already connected"); return; }
      if (room.peers.size >= MAX_PEERS_PER_ROOM) { socket.close(1008, "Room is full"); return; }
      if (!reservation) room.reservations.set(roleKey, { tokenHash, disconnectedAt: null });
      else reservation.disconnectedAt = null;
      clearTimeout(joinTimeout);
      currentRoom = roomId;
      peer.role = roleKey;
      room.peers.set(peer.id, peer);
      room.touchedAt = now;
      send(peer, { type: "joined", peerCount: room.peers.size });
      if (room.peers.size === 2) for (const other of room.peers.values()) send(other, { type: "peer-joined" });
      return;
    }

    if (!currentRoom) { socket.close(1008, "Join a room first"); return; }
    const room = rooms.get(currentRoom);
    if (!room) { socket.close(1011, "Room expired"); return; }
    if (data.type === "heartbeat") { room.touchedAt = now; return; }
    if (data.type !== "offer" && data.type !== "answer" && data.type !== "ice") {
      socket.close(1008, "Unsupported message type"); return;
    }
    const payload = data.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      socket.close(1007, "Invalid signaling payload"); return;
    }
    if (JSON.stringify(payload).length > 48 * 1024) { socket.close(1009, "Signaling payload too large"); return; }
    for (const other of room.peers.values()) if (other.id !== peer.id) send(other, { type: data.type, payload });
    room.touchedAt = now;
  });

  socket.on("close", () => { clearTimeout(joinTimeout); leave(peer, currentRoom); });
  socket.on("error", () => { clearTimeout(joinTimeout); leave(peer, currentRoom); });
});

const cleanup = setInterval(() => {
  const now = Date.now();
  for (const [roomId, room] of rooms) {
    const reconnectExpired = [...room.reservations.values()].some((reservation) =>
      reservation.disconnectedAt !== null && now - reservation.disconnectedAt > RECONNECT_GRACE_MS
    );
    if (now - room.touchedAt > ROOM_TTL_MS || reconnectExpired) {
      for (const peer of room.peers.values()) {
        send(peer, { type: "room-expired" });
        peer.socket.close(1000, "Room expired");
      }
      rooms.delete(roomId);
    }
  }
}, 60_000);
cleanup.unref();

httpServer.listen(PORT, () => console.log(`Blitz Share signaling listening on :${PORT}`));

function shutdown() {
  clearInterval(cleanup);
  for (const peer of wss.clients) peer.close(1001, "Server shutting down");
  for (const peer of boardWss.clients) peer.close(1001, "Server shutting down");
  boardWss.close();
  httpServer.close(() => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
