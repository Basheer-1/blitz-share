import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { spawn, ChildProcess } from "node:child_process";
import { after, before, test } from "node:test";
import { WebSocket } from "ws";

let serverProcess: ChildProcess | undefined;
let signalUrl: string;
let port: number;

async function getFreePort() {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  if (!address || typeof address === "string") throw new Error("Could not allocate a test port.");
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitForServer() {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      if (response.ok) return;
    } catch { /* server is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Signaling server did not become healthy in time.");
}

function waitForMessage(socket: WebSocket) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData) => {
      cleanup();
      try { resolve(JSON.parse(raw.toString()) as Record<string, unknown>); }
      catch (error) { reject(error); }
    };
    const onError = (error: Error) => { cleanup(); reject(error); };
    const cleanup = () => {
      socket.off("message", onMessage);
      socket.off("error", onError);
    };
    socket.once("message", onMessage);
    socket.once("error", onError);
  });
}

async function connectAndJoin(payload: Record<string, unknown>) {
  const socket = new WebSocket(signalUrl);
  await once(socket, "open");
  const response = waitForMessage(socket);
  socket.send(JSON.stringify(payload));
  return { socket, response: await response };
}

async function expectRejected(payload: Record<string, unknown>) {
  const socket = new WebSocket(signalUrl);
  await once(socket, "open");
  const closed = once(socket, "close");
  socket.send(JSON.stringify(payload));
  const [code] = await closed;
  assert.equal(code, 1008);
}

before(async () => {
  port = await getFreePort();
  signalUrl = `ws://127.0.0.1:${port}/signal`;
  serverProcess = spawn("tsx", ["src/server.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), NODE_ENV: "test", ALLOWED_ORIGINS: "" },
    stdio: "ignore"
  });
  await waitForServer();
});

after(async () => {
  if (serverProcess && !serverProcess.killed && serverProcess.exitCode === null) {
    serverProcess.kill("SIGTERM");
    await once(serverProcess, "exit");
  }
});

test("room roles are capability-bound and can rejoin within the reservation window", async () => {
  const roomId = "a".repeat(32);
  const senderToken = "s".repeat(43);
  const receiverToken = "r".repeat(43);
  const wrongToken = "x".repeat(43);

  const sender = await connectAndJoin({
    type: "join", roomId, role: "sender",
    reconnectToken: senderToken, receiverReconnectToken: receiverToken
  });
  assert.deepEqual(sender.response, { type: "joined", peerCount: 1 });

  await expectRejected({ type: "join", roomId, role: "receiver", reconnectToken: wrongToken });

  const receiver = await connectAndJoin({ type: "join", roomId, role: "receiver", reconnectToken: receiverToken });
  assert.deepEqual(receiver.response, { type: "joined", peerCount: 2 });
  assert.equal((await waitForMessage(sender.socket)).type, "peer-joined");

  await expectRejected({ type: "join", roomId, role: "receiver", reconnectToken: receiverToken });
  await expectRejected({
    type: "join", roomId, role: "sender",
    reconnectToken: wrongToken, receiverReconnectToken: receiverToken
  });

  const peerLeft = waitForMessage(receiver.socket);
  sender.socket.close();
  await once(sender.socket, "close");
  assert.equal((await peerLeft).type, "peer-left");

  const rejoined = await connectAndJoin({
    type: "join", roomId, role: "sender",
    reconnectToken: senderToken, receiverReconnectToken: receiverToken
  });
  assert.deepEqual(rejoined.response, { type: "joined", peerCount: 2 });
  assert.equal((await waitForMessage(receiver.socket)).type, "peer-joined");

  rejoined.socket.close();
  receiver.socket.close();
});

test("short room codes allow a receiver to claim its own reconnect capability", async () => {
  const roomId = "B7K4N9Q2MX";
  const senderToken = "s".repeat(43);
  const receiverToken = "r".repeat(43);

  const sender = await connectAndJoin({
    type: "join", roomId, role: "sender", reconnectToken: senderToken
  });
  assert.deepEqual(sender.response, { type: "joined", peerCount: 1 });

  const receiver = await connectAndJoin({
    type: "join", roomId, role: "receiver", reconnectToken: receiverToken
  });
  assert.deepEqual(receiver.response, { type: "joined", peerCount: 2 });
  assert.equal((await waitForMessage(sender.socket)).type, "peer-joined");

  await expectRejected({
    type: "join", roomId, role: "receiver", reconnectToken: "x".repeat(43)
  });

  const peerLeft = waitForMessage(receiver.socket);
  sender.socket.close();
  await once(sender.socket, "close");
  assert.equal((await peerLeft).type, "peer-left");

  const rejoined = await connectAndJoin({
    type: "join", roomId, role: "sender", reconnectToken: senderToken
  });
  assert.deepEqual(rejoined.response, { type: "joined", peerCount: 2 });
  assert.equal((await waitForMessage(receiver.socket)).type, "peer-joined");

  rejoined.socket.close();
  receiver.socket.close();
});
