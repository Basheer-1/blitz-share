import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

const PARTICIPANT_TARGETS = [2, 10, 25, 50, 64] as const;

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

async function waitForServer(port: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
    } catch { /* server is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Signaling server did not become healthy.");
}

function waitForType(socket: WebSocket, type: string, timeoutMs = 10_000) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${type}.`));
    }, timeoutMs);
    const onMessage = (raw: WebSocket.RawData) => {
      let message: Record<string, unknown>;
      try { message = JSON.parse(raw.toString()) as Record<string, unknown>; }
      catch { return; }
      if (message.type !== type) return;
      cleanup();
      resolve(message);
    };
    const onError = (error: Error) => { cleanup(); reject(error); };
    const onClose = (code: number, reason: Buffer) => {
      cleanup();
      reject(new Error(`Socket closed before ${type}: ${code} ${reason.toString()}`));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off("message", onMessage);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    socket.on("message", onMessage);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

test("board signaling supports 2, 10, 25, 50, and 64 concurrent participants", { timeout: 60_000 }, async () => {
  const port = await getFreePort();
  const boardUrl = `ws://127.0.0.1:${port}/board-signal`;
  const boardId = randomUUID().replace(/-/g, "");
  const boardToken = randomUUID().replace(/-/g, "") + "abcdefghijk";
  const serverProcess: ChildProcess = spawn("tsx", ["src/server.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), NODE_ENV: "test", ALLOWED_ORIGINS: "" },
    stdio: "ignore"
  });
  const sockets: WebSocket[] = [];
  const peerIds: string[] = [];

  try {
    await waitForServer(port);
    const checkpoints = new Map<number, number>();

    for (let index = 1; index <= 64; index += 1) {
      const socket = new WebSocket(boardUrl);
      sockets.push(socket);
      await once(socket, "open");
      const joined = waitForType(socket, "board-joined");
      const peerId = randomUUID();
      peerIds.push(peerId);
      socket.send(JSON.stringify({
        type: "join-board",
        boardId,
        boardToken,
        peerId,
        name: `Peer ${index}`,
        storageBytes: 2_000_000_000
      }));
      const response = await joined;
      assert.equal(response.type, "board-joined");
      assert.equal((response.peers as unknown[]).length, index - 1);

      if (PARTICIPANT_TARGETS.includes(index as typeof PARTICIPANT_TARGETS[number])) {
        checkpoints.set(index, (response.peers as unknown[]).length + 1);
      }
    }

    assert.deepEqual([...checkpoints.entries()], [[2, 2], [10, 10], [25, 25], [50, 50], [64, 64]]);

    const fileId = randomUUID();
    const fileEvents = sockets.map((socket) => waitForType(socket, "file-added"));
    sockets[0].send(JSON.stringify({
      type: "publish-file",
      fileId,
      name: "load-check.txt",
      size: 128,
      mimeType: "text/plain",
      sha256: "a".repeat(64)
    }));

    const delivered = await Promise.all(fileEvents);
    assert.equal(delivered.length, 64);
    for (const event of delivered) {
      assert.equal((event.file as Record<string, unknown>).id, fileId);
    }

    // Exercise addressed signaling across the whole board without broadcasting offers.
    for (let index = 1; index < sockets.length; index += 1) {
      const routedOffer = waitForType(sockets[index], "offer");
      sockets[0].send(JSON.stringify({
        type: "offer",
        targetPeerId: peerIds[index],
        payload: { type: "offer", sdp: "v=0\\r\\no=- 0 0 IN IP4 127.0.0.1\\r\\n" }
      }));
      const received = await routedOffer;
      assert.equal(received.fromPeerId, peerIds[0]);
      assert.equal(received.type, "offer");
    }

    // A departing replica is removed from the catalogue and roster for every remaining peer.
    const peerLeft = waitForType(sockets[0], "peer-left");
    const catalogue = waitForType(sockets[0], "catalogue-snapshot");
    sockets[sockets.length - 1].close();
    const [departure, snapshot] = await Promise.all([peerLeft, catalogue]);
    assert.equal(departure.peerId, peerIds[peerIds.length - 1]);
    const file = (snapshot.files as Array<{ id: string; replicaPeerIds: string[] }>).find((item) => item.id === fileId);
    assert.ok(file);
    assert.equal(file.replicaPeerIds.includes(peerIds[peerIds.length - 1]), false);
  } finally {
    for (const socket of sockets) {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close();
    }
    await Promise.all(sockets.map(async (socket) => {
      if (socket.readyState !== WebSocket.CLOSED) await once(socket, "close").catch(() => undefined);
    }));
    if (!serverProcess.killed && serverProcess.exitCode === null) {
      serverProcess.kill("SIGTERM");
      await once(serverProcess, "exit");
    }
  }
});
