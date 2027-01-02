import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

let serverProcess: ChildProcess | undefined;
let boardUrl = "";
let port = 0;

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
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
    } catch { /* server is starting */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Signaling server did not become healthy.");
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

function waitForType(socket: WebSocket, type: string) {
  return new Promise<Record<string, unknown>>((resolve) => {
    const onMessage = (raw: WebSocket.RawData) => {
      let event: Record<string, unknown>;
      try { event = JSON.parse(raw.toString()) as Record<string, unknown>; }
      catch { return; }
      if (event.type !== type) return;
      socket.off("message", onMessage);
      resolve(event);
    };
    socket.on("message", onMessage);
  });
}
async function joinDrop(ip: string) {
  const socket = new WebSocket(boardUrl, { headers: { "x-forwarded-for": ip } });
  await once(socket, "open");
  const response = waitForMessage(socket);
  socket.send(JSON.stringify({ type: "join-drop", peerId: randomUUID(), storageBytes: 2_000_000_000 }));
  return { socket, response: await response };
}

async function joinBoard(boardId: string, boardToken: string, name: string) {
  const socket = new WebSocket(boardUrl);
  await once(socket, "open");
  const response = waitForMessage(socket);
  socket.send(JSON.stringify({
    type: "join-board", boardId, boardToken, peerId: randomUUID(), name, storageBytes: 2_000_000_000
  }));
  return { socket, response: await response };
}

before(async () => {
  port = await getFreePort();
  boardUrl = `ws://127.0.0.1:${port}/board-signal`;
  serverProcess = spawn("tsx", ["src/server.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), NODE_ENV: "test", ALLOWED_ORIGINS: "", DROP_IDLE_TTL_MS: "180", BOARD_CLEANUP_INTERVAL_MS: "25" },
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

test("anonymous drop groups by observed network IP and expires after inactivity or last disconnect", async () => {
  const first = await joinDrop("203.0.113.10");
  assert.equal(first.response.type, "board-joined");
  assert.equal(first.response.dropMode, true);
  assert.equal(first.response.generation, 0);

  const firstPeerJoined = waitForMessage(first.socket);
  const second = await joinDrop("203.0.113.10");
  assert.equal((await firstPeerJoined).type, "peer-joined");
  assert.equal((second.response.peers as unknown[]).length, 1);

  const isolated = await joinDrop("198.51.100.9");
  assert.equal((isolated.response.peers as unknown[]).length, 0);

  const fileId = randomUUID();
  const firstAdded = waitForMessage(first.socket);
  const secondAdded = waitForMessage(second.socket);
  first.socket.send(JSON.stringify({
    type: "publish-file", fileId, name: "temporary.txt", size: 4,
    mimeType: "text/plain", sha256: "a".repeat(64)
  }));
  assert.equal((await firstAdded).type, "file-added");
  assert.equal((await secondAdded).type, "file-added");

  // A connected peer keeps the drop alive even when there is no activity.
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(first.socket.readyState, WebSocket.OPEN);
  assert.equal(second.socket.readyState, WebSocket.OPEN);

  const firstClosed = once(first.socket, "close");
  const secondClosed = once(second.socket, "close");
  const isolatedClosed = once(isolated.socket, "close");
  first.socket.close();
  second.socket.close();
  isolated.socket.close();
  await Promise.all([firstClosed, secondClosed, isolatedClosed]);

  // The last disconnect starts the grace period; it must not clear immediately.
  await new Promise((resolve) => setTimeout(resolve, 75));
  const duringGrace = await joinDrop("203.0.113.10");
  assert.equal(duringGrace.response.generation, 0);
  assert.equal((duringGrace.response.files as unknown[]).length, 1);
  duringGrace.socket.close();
  await new Promise((resolve) => setTimeout(resolve, 250));

  const afterIdle = await joinDrop("203.0.113.10");
  assert.equal(afterIdle.response.generation, 1);
  assert.deepEqual(afterIdle.response.files, []);

  const secondFileId = randomUUID();
  const added = waitForMessage(afterIdle.socket);
  afterIdle.socket.send(JSON.stringify({
    type: "publish-file", fileId: secondFileId, name: "leave.txt", size: 4,
    mimeType: "text/plain", sha256: "b".repeat(64)
  }));
  assert.equal((await added).type, "file-added");
  const afterIdleClosed = once(afterIdle.socket, "close");
  afterIdle.socket.close();
  await afterIdleClosed;

  await new Promise((resolve) => setTimeout(resolve, 250));
  const afterDisconnect = await joinDrop("203.0.113.10");
  assert.equal(afterDisconnect.response.generation, 2);
  assert.deepEqual(afterDisconnect.response.files, []);
  afterDisconnect.socket.close();
});

test("equal peers share catalogue, replica state, and deletion tombstones", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const token = "b".repeat(43);
  const first = await joinBoard(boardId, token, "Laptop");
  assert.equal(first.response.type, "board-joined");
  assert.deepEqual(first.response.peers, []);

  const firstPeerJoined = waitForMessage(first.socket);
  const second = await joinBoard(boardId, token, "Phone");
  assert.equal(second.response.type, "board-joined");
  assert.equal((await firstPeerJoined).type, "peer-joined");

  const fileId = randomUUID();
  const firstFileEvent = waitForMessage(first.socket);
  const secondFileEvent = waitForMessage(second.socket);
  first.socket.send(JSON.stringify({
    type: "publish-file", fileId, name: "notes.pdf", size: 12345,
    mimeType: "application/pdf", sha256: "a".repeat(64)
  }));
  assert.equal((await firstFileEvent).type, "file-added");
  assert.equal((await secondFileEvent).type, "file-added");

  const firstReplicaEvent = waitForMessage(first.socket);
  const secondReplicaEvent = waitForMessage(second.socket);
  second.socket.send(JSON.stringify({ type: "replica-ready", fileId }));
  const replicaUpdate = await firstReplicaEvent;
  assert.equal(replicaUpdate.type, "file-updated");
  assert.equal((replicaUpdate.file as Record<string, unknown>).replicaPeerIds instanceof Array, true);
  assert.equal((await secondReplicaEvent).type, "file-updated");

  const firstReplicaLostEvent = waitForMessage(first.socket);
  const secondReplicaLostEvent = waitForMessage(second.socket);
  second.socket.send(JSON.stringify({ type: "replica-lost", fileId }));
  const lostUpdate = await firstReplicaLostEvent;
  assert.equal(lostUpdate.type, "file-updated");
  assert.equal((lostUpdate.file as Record<string, unknown>).replicaPeerIds instanceof Array, true);
  assert.equal((lostUpdate.file as { replicaPeerIds: string[] }).replicaPeerIds.includes(String(second.response.peerId)), false);
  assert.equal((await secondReplicaLostEvent).type, "file-updated");

  const firstDeleteEvent = waitForMessage(first.socket);
  const secondDeleteEvent = waitForMessage(second.socket);
  second.socket.send(JSON.stringify({ type: "remove-file", fileId }));
  assert.equal((await firstDeleteEvent).type, "file-removed");
  assert.equal((await secondDeleteEvent).type, "file-removed");

  const reconnect = await joinBoard(boardId, token, "Tablet");
  assert.equal(reconnect.response.type, "board-joined");
  assert.deepEqual(reconnect.response.files, []);
  assert.equal((reconnect.response.tombstones as unknown[]).length, 1);

  first.socket.close();
  second.socket.close();
  reconnect.socket.close();
});

test("board invitations are capability-bound", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const owner = await joinBoard(boardId, "c".repeat(43), "Owner");
  assert.equal(owner.response.type, "board-joined");
  const wrong = new WebSocket(boardUrl);
  await once(wrong, "open");
  const closed = once(wrong, "close");
  wrong.send(JSON.stringify({
    type: "join-board", boardId, boardToken: "d".repeat(43),
    peerId: randomUUID(), name: "Intruder", storageBytes: 0
  }));
  const [code] = await closed;
  assert.equal(code, 1008);
  owner.socket.close();
});

test("file payload fields and binary WebSocket frames are rejected", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const peer = await joinBoard(boardId, "e".repeat(43), "Peer");
  const closed = once(peer.socket, "close");
  peer.socket.send(JSON.stringify({
    type: "publish-file", fileId: randomUUID(), name: "payload.bin",
    size: 1, mimeType: "application/octet-stream", sha256: "f".repeat(64),
    fileBytes: "this-must-never-be-accepted"
  }));
  const [code] = await closed;
  assert.equal(code, 1008);

  const binaryPeer = await joinBoard(randomUUID().replace(/-/g, ""), "g".repeat(43), "Binary sender");
  assert.equal(binaryPeer.response.type, "board-joined");
  const binaryClosed = once(binaryPeer.socket, "close");
  binaryPeer.socket.send(Buffer.from([0, 1, 2, 3]));
  const [binaryCode] = await binaryClosed;
  assert.equal(binaryCode, 1008);
});

test("peer signaling is addressed and rejects non-SDP payload fields", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const token = "h".repeat(43);
  const first = await joinBoard(boardId, token, "First");
  const second = await joinBoard(boardId, token, "Second");
  const firstPeerId = String(first.response.peerId);
  const secondPeerId = String(second.response.peerId);

  const routed = waitForMessage(second.socket);
  first.socket.send(JSON.stringify({
    type: "offer",
    targetPeerId: secondPeerId,
    payload: { type: "offer", sdp: "v=0\\r\\no=- 0 0 IN IP4 127.0.0.1\\r\\n" }
  }));
  const received = await routed;
  assert.equal(received.type, "offer");
  assert.equal(received.fromPeerId, firstPeerId);

  const closed = once(first.socket, "close");
  first.socket.send(JSON.stringify({
    type: "offer",
    targetPeerId: secondPeerId,
    payload: { type: "offer", sdp: "v=0", fileBytes: "not-signaling-data" }
  }));
  const [code] = await closed;
  assert.equal(code, 1008);
  second.socket.close();
});


test("restored deletion history prevents stale files from being republished", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const token = "j".repeat(43);
  const owner = await joinBoard(boardId, token, "Owner");
  const ownerPeerJoined = waitForMessage(owner.socket);
  const replica = await joinBoard(boardId, token, "Replica");
  assert.equal((await ownerPeerJoined).type, "peer-joined");
  const fileId = randomUUID();

  const ownerAdded = waitForMessage(owner.socket);
  const replicaAdded = waitForMessage(replica.socket);
  owner.socket.send(JSON.stringify({
    type: "publish-file", fileId, name: "old-copy.pdf", size: 42,
    mimeType: "application/pdf", sha256: "a".repeat(64)
  }));
  assert.equal((await ownerAdded).type, "file-added");
  assert.equal((await replicaAdded).type, "file-added");

  const ownerRemoved = waitForMessage(owner.socket);
  const replicaRemoved = waitForMessage(replica.socket);
  replica.socket.send(JSON.stringify({
    type: "restore-tombstones",
    tombstones: [{
      fileId, version: 7, deletedAt: Date.now(), deletedBy: String(owner.response.peerId)
    }]
  }));
  assert.equal((await ownerRemoved).type, "file-removed");
  assert.equal((await replicaRemoved).type, "file-removed");

  const stalePublish = waitForMessage(owner.socket);
  owner.socket.send(JSON.stringify({
    type: "publish-file", fileId, name: "old-copy.pdf", size: 42,
    mimeType: "application/pdf", sha256: "a".repeat(64)
  }));
  assert.equal((await stalePublish).type, "file-rejected");

  const returning = await joinBoard(boardId, token, "Returning peer");
  assert.equal(returning.response.type, "board-joined");
  assert.equal((returning.response.files as unknown[]).length, 0);
  const restored = returning.response.tombstones as Array<{ fileId: string; version: number }>;
  assert.equal(restored.length, 1);
  assert.equal(restored[0].fileId, fileId);
  assert.ok(restored[0].version >= 7);

  owner.socket.close();
  replica.socket.close();
  returning.socket.close();
});


test("browser-persisted catalogue metadata rebuilds a fresh coordinator without trusting replica claims", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const token = "k".repeat(43);
  const owner = await joinBoard(boardId, token, "Owner");
  const ownerJoined = waitForMessage(owner.socket);
  const restoringPeer = await joinBoard(boardId, token, "Restoring peer");
  // The restoring peer's join notification is sent before its catalogue restore.
  assert.equal((await ownerJoined).type, "peer-joined");

  const fileId = randomUUID();
  const ownerAdded = waitForMessage(owner.socket);
  const restoringAdded = waitForMessage(restoringPeer.socket);
  restoringPeer.socket.send(JSON.stringify({
    type: "restore-catalogue",
    files: [{
      id: fileId, name: "remembered.pdf", size: 2048,
      mimeType: "application/pdf", sha256: "b".repeat(64),
      createdAt: Date.now(), createdBy: String(owner.response.peerId),
      version: 12
    }]
  }));
  assert.equal((await ownerAdded).type, "file-added");
  const restoredEvent = await restoringAdded;
  assert.equal(restoredEvent.type, "file-added");
  assert.deepEqual((restoredEvent.file as { replicaPeerIds: string[] }).replicaPeerIds, []);
  assert.equal((restoredEvent.file as { uploading: boolean }).uploading, true);

  // The original uploader's restored local copy is not a receiver acknowledgement.
  const ownerState = waitForMessage(owner.socket);
  const restoringState = waitForMessage(restoringPeer.socket);
  owner.socket.send(JSON.stringify({
    type: "replica-batch", replicas: [{ fileId, available: true }]
  }));
  assert.equal((ownerState.file as { uploading: boolean }).uploading, true);
  assert.equal((await restoringState).type, "file-updated");

  // A different live peer with a durable local copy makes the restored file visible.
  const ownerVerified = waitForMessage(owner.socket);
  const restoringVerified = waitForMessage(restoringPeer.socket);
  restoringPeer.socket.send(JSON.stringify({
    type: "replica-batch", replicas: [{ fileId, available: true }]
  }));
  assert.equal((ownerVerified.file as { uploading: boolean }).uploading, false);
  assert.equal((await restoringVerified).type, "file-updated");

  const returning = await joinBoard(boardId, token, "Returning peer");
  assert.equal(returning.response.type, "board-joined");
  const files = returning.response.files as Array<{ id: string; version: number; replicaPeerIds: string[]; uploading: boolean }>;
  assert.equal(files.length, 1);
  assert.equal(files[0].id, fileId);
  assert.ok(files[0].version >= 12);
  assert.deepEqual(files[0].replicaPeerIds, [String(owner.response.peerId), String(restoringPeer.response.peerId)]);
  assert.equal(files[0].uploading, false);

  owner.socket.close();
  restoringPeer.socket.close();
  returning.socket.close();
});


test("batched local file manifests are published to every board participant", async () => {
  const boardId = randomUUID().replace(/-/g, "");
  const token = "m".repeat(43);
  const owner = await joinBoard(boardId, token, "Owner");
  const ownerPeerJoined = waitForMessage(owner.socket);
  const publisher = await joinBoard(boardId, token, "Publisher");
  assert.equal((await ownerPeerJoined).type, "peer-joined");

  const ownerAdded = waitForMessage(owner.socket);
  const publisherAdded = waitForMessage(publisher.socket);
  const fileId = randomUUID();
  publisher.socket.send(JSON.stringify({
    type: "publish-files",
    files: [{
      fileId, name: "batch-upload.zip", size: 4096,
      mimeType: "application/zip", sha256: "c".repeat(64)
    }]
  }));
  assert.equal((await ownerAdded).type, "file-added");
  const published = await publisherAdded;
  assert.equal(published.type, "file-added");
  assert.deepEqual((published.file as { replicaPeerIds: string[] }).replicaPeerIds, [String(publisher.response.peerId)]);

  const ownerLost = waitForMessage(owner.socket);
  const publisherLost = waitForMessage(publisher.socket);
  publisher.socket.send(JSON.stringify({
    type: "replica-batch", replicas: [{ fileId, available: false }]
  }));
  const lost = await ownerLost;
  assert.equal(lost.type, "file-updated");
  assert.deepEqual((lost.file as { replicaPeerIds: string[] }).replicaPeerIds, []);
  assert.equal((await publisherLost).type, "file-updated");

  const returning = await joinBoard(boardId, token, "Returning");
  const files = returning.response.files as Array<{ id: string; replicaPeerIds: string[] }>;
  assert.equal(files.length, 1);
  assert.equal(files[0].id, fileId);
  assert.deepEqual(files[0].replicaPeerIds, []);

  owner.socket.close();
  publisher.socket.close();
  returning.socket.close();
});


test("Local Wi-Fi notepad is shared, restored to new peers, and cleared for everyone", async () => {
  const first = await joinDrop("192.0.2.44");
  assert.equal(first.response.notepad, "");
  assert.equal(first.response.notepadRevision, 0);

  const firstPeerJoined = waitForMessage(first.socket);
  const second = await joinDrop("192.0.2.44");
  assert.equal((await firstPeerJoined).type, "peer-joined");

  const firstUpdate = waitForMessage(first.socket);
  const secondUpdate = waitForMessage(second.socket);
  second.socket.send(JSON.stringify({ type: "save-notepad", text: "Shared across the network" }));
  const firstSaved = await firstUpdate;
  const secondSaved = await secondUpdate;
  assert.equal(firstSaved.type, "notepad-updated");
  assert.equal(firstSaved.text, "Shared across the network");
  assert.equal(secondSaved.text, "Shared across the network");
  assert.equal(firstSaved.revision, 1);

  const firstThirdJoined = waitForMessage(first.socket);
  const secondThirdJoined = waitForMessage(second.socket);
  const third = await joinDrop("192.0.2.44");
  assert.equal((await firstThirdJoined).type, "peer-joined");
  assert.equal((await secondThirdJoined).type, "peer-joined");
  assert.equal(third.response.notepad, "Shared across the network");
  assert.equal(third.response.notepadRevision, 1);

  const firstCleared = waitForMessage(first.socket);
  const secondCleared = waitForMessage(second.socket);
  const thirdCleared = waitForMessage(third.socket);
  first.socket.send(JSON.stringify({ type: "clear-notepad" }));
  for (const event of await Promise.all([firstCleared, secondCleared, thirdCleared])) {
    assert.equal(event.type, "notepad-updated");
    assert.equal(event.text, "");
    assert.equal(event.revision, 2);
  }

  first.socket.close();
  second.socket.close();
  third.socket.close();
});


test("anonymous drop serializes uploads and removes unfinished files when their sender leaves", async () => {
  const first = await joinDrop("192.0.2.77");
  const second = await joinDrop("192.0.2.77");
  assert.equal((await waitForMessage(first.socket)).type, "peer-joined");

  const firstGranted = waitForType(first.socket, "upload-lock-granted");
  const initialLockState = waitForType(second.socket, "upload-lock-state");
  first.socket.send(JSON.stringify({ type: "upload-lock-request" }));
  assert.equal((await firstGranted).type, "upload-lock-granted");
  const initialState = await initialLockState;
  assert.equal(initialState.type, "upload-lock-state");
  assert.equal(initialState.activePeerId, first.response.peerId);
  assert.deepEqual(initialState.queue, []);

  const queued = waitForType(second.socket, "upload-lock-state");
  second.socket.send(JSON.stringify({ type: "upload-lock-request" }));
  const queueState = await queued;
  assert.equal(queueState.type, "upload-lock-state");
  assert.equal(queueState.activePeerId, first.response.peerId);
  assert.deepEqual(queueState.queue, [second.response.peerId]);

  const fileId = randomUUID();
  const pendingFile = waitForType(second.socket, "file-added");
  first.socket.send(JSON.stringify({
    type: "publish-files",
    files: [{
      fileId,
      name: "streaming.bin",
      size: 1024,
      mimeType: "application/octet-stream",
      sha256: "c".repeat(64),
      uploading: true
    }]
  }));
  const published = await pendingFile;
  assert.equal(published.type, "file-added");
  assert.equal((published.file as Record<string, unknown>).uploading, true);

  const secondGranted = waitForType(second.socket, "upload-lock-granted");
  first.socket.send(JSON.stringify({ type: "upload-lock-release" }));
  assert.equal((await secondGranted).type, "upload-lock-granted");

  const peerLeft = waitForType(second.socket, "peer-left");
  const snapshot = waitForType(second.socket, "catalogue-snapshot");
  first.socket.close();
  assert.equal((await peerLeft).type, "peer-left");
  const remaining = await snapshot;
  assert.equal(remaining.type, "catalogue-snapshot");
  assert.deepEqual(remaining.files, []);

  second.socket.send(JSON.stringify({ type: "upload-lock-release" }));
  second.socket.close();
});


test("streamed file becomes visible only after a receiver confirms its durable replica", async () => {
  const sender = await joinDrop("192.0.2.88");
  const receiver = await joinDrop("192.0.2.88");
  assert.equal((await waitForMessage(sender.socket)).type, "peer-joined");

  const fileId = randomUUID();
  const offered = waitForType(receiver.socket, "file-added");
  sender.socket.send(JSON.stringify({
    type: "publish-files",
    files: [{
      fileId,
      name: "verified-stream.bin",
      size: 4096,
      mimeType: "application/octet-stream",
      sha256: "d".repeat(64),
      uploading: true
    }]
  }));
  const pending = await offered;
  assert.equal(pending.type, "file-added");
  assert.equal((pending.file as Record<string, unknown>).uploading, true);

  // Saving a durable copy on the sender must not expose the file to the drop.
  const senderSaved = waitForType(sender.socket, "file-updated");
  const receiverStillPending = waitForType(receiver.socket, "file-updated");
  sender.socket.send(JSON.stringify({
    type: "publish-files",
    files: [{
      fileId,
      name: "verified-stream.bin",
      size: 4096,
      mimeType: "application/octet-stream",
      sha256: "d".repeat(64),
      uploading: false
    }]
  }));
  const senderSavedEvent = await senderSaved;
  assert.equal(senderSavedEvent.type, "file-updated");
  assert.equal((senderSavedEvent.file as Record<string, unknown>).uploading, true);
  assert.equal((await receiverStillPending).type, "file-updated");

  const completed = waitForType(sender.socket, "file-updated");
  const receiverUpdate = waitForType(receiver.socket, "file-updated");
  receiver.socket.send(JSON.stringify({ type: "replica-ready", fileId }));
  const update = await completed;
  assert.equal(update.type, "file-updated");
  assert.equal((update.file as Record<string, unknown>).uploading, false);
  assert.deepEqual((update.file as Record<string, unknown>).replicaPeerIds, [
    sender.response.peerId,
    receiver.response.peerId
  ]);
  const receiverEvent = await receiverUpdate;
  assert.equal(receiverEvent.type, "file-updated");

  // A third device joining later must receive the completed catalogue entry
  // together with the currently online peers that hold verified replicas.
  const third = await joinDrop("192.0.2.88");
  assert.equal(third.response.type, "board-joined");
  assert.equal((third.response.files as Array<Record<string, unknown>>).length, 1);
  const thirdFile = (third.response.files as Array<Record<string, unknown>>)[0];
  assert.equal(thirdFile.uploading, false);
  assert.equal((thirdFile.replicaPeerIds as string[]).length, 2);
  assert.equal((third.response.peers as unknown[]).length, 2);

  const peerLeft = waitForType(receiver.socket, "peer-left");
  const snapshot = waitForType(receiver.socket, "catalogue-snapshot");
  sender.socket.close();
  assert.equal((await peerLeft).type, "peer-left");
  const remaining = await snapshot;
  assert.equal(remaining.type, "catalogue-snapshot");
  assert.equal((remaining.files as Array<Record<string, unknown>>).length, 1);
  assert.deepEqual((remaining.files as Array<Record<string, unknown>>)[0].replicaPeerIds, [receiver.response.peerId]);
  third.socket.close();
  receiver.socket.close();
});
