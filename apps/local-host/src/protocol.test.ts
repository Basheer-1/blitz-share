import test from "node:test";
import assert from "node:assert/strict";
import { allowSignal, isValidPeerSignal } from "./protocol.js";

const sessionId = "a3f9f1a8-2e54-4e4c-9a2a-6e11e3d42a11";

test("accepts a valid local peer init envelope", () => {
  assert.equal(isValidPeerSignal({ kind: "init", sessionId }), true);
});

test("accepts bounded SDP offer and answer messages", () => {
  for (const type of ["offer", "answer"]) {
    assert.equal(isValidPeerSignal({
      kind: "signal", sessionId, message: { type, payload: { type, sdp: "v=0\r\n" } }
    }), true);
  }
});

test("accepts ICE candidates and rejects malformed signaling", () => {
  assert.equal(isValidPeerSignal({
    kind: "signal", sessionId, message: { type: "ice", payload: { candidate: "candidate:1 1 udp 1 192.168.1.2 5000 typ host" } }
  }), true);
  assert.equal(isValidPeerSignal({ kind: "signal", sessionId, message: { type: "offer", payload: { type: "answer", sdp: "x" } } }), false);
  assert.equal(isValidPeerSignal({ kind: "signal", sessionId, message: { type: "ice", payload: { candidate: "x".repeat(4097) } } }), false);
  assert.equal(isValidPeerSignal({ kind: "signal", sessionId, message: { type: "other", payload: {} } }), false);
  assert.equal(isValidPeerSignal({ kind: "init", sessionId: "not-a-uuid" }), false);
  assert.equal(isValidPeerSignal(null), false);
});

test("bounds SDP payload size", () => {
  assert.equal(isValidPeerSignal({
    kind: "signal", sessionId, message: { type: "offer", payload: { type: "offer", sdp: "x".repeat(32 * 1024 + 1) } }
  }), false);
});

test("rate limiter permits normal ICE bursts and blocks excess signaling", () => {
  const client = { signalWindowStarted: 1_000, signalCount: 0 };
  for (let i = 0; i < 240; i += 1) assert.equal(allowSignal(client, 1_500), true);
  assert.equal(allowSignal(client, 1_500), false);
  assert.equal(allowSignal(client, 11_000), true);
  assert.equal(client.signalCount, 1);
});

test("origin allowlist matches exact HTTPS origins only", async () => {
  const { isAllowedOrigin } = await import("./protocol.js");
  const allowed = new Set(["https://blitz-share.vercel.app"]);
  assert.equal(isAllowedOrigin("https://blitz-share.vercel.app", allowed), true);
  assert.equal(isAllowedOrigin("https://evil.example", allowed), false);
  assert.equal(isAllowedOrigin("https://blitz-share.vercel.app.evil.example", allowed), false);
  assert.equal(isAllowedOrigin(undefined, allowed), false);
});
