import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { computeHashChainPrefix } from "../../web/src/lib/p2p";

const CHUNK_SIZE = 16 * 1024;

function referenceHashChain(bytes: Uint8Array, endOffset: number) {
  let previous = Buffer.alloc(32);
  for (let offset = 0; offset < endOffset; offset += CHUNK_SIZE) {
    const chunk = Buffer.from(bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, endOffset)));
    previous = createHash("sha256").update(Buffer.concat([previous, chunk])).digest();
  }
  return previous.toString("hex");
}

function toHex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("source prefix hash chain matches the reference at committed chunk boundaries", async () => {
  const bytes = Uint8Array.from({ length: CHUNK_SIZE * 2 + 37 }, (_, index) => (index * 31) % 251);
  const file = new Blob([bytes.buffer as ArrayBuffer]);

  const firstCheckpoint = await computeHashChainPrefix(file, CHUNK_SIZE);
  const secondCheckpoint = await computeHashChainPrefix(file, CHUNK_SIZE * 2);
  const completeFile = await computeHashChainPrefix(file, file.size);

  assert.equal(toHex(firstCheckpoint), referenceHashChain(bytes, CHUNK_SIZE));
  assert.equal(toHex(secondCheckpoint), referenceHashChain(bytes, CHUNK_SIZE * 2));
  assert.equal(toHex(completeFile), referenceHashChain(bytes, bytes.length));
});

test("source prefix hash chain rejects offsets that are not committed chunk boundaries", async () => {
  const file = new Blob(["resume-test"]);
  await assert.rejects(
    () => computeHashChainPrefix(file, 3),
    /valid source-file chunk boundary/
  );
  await assert.rejects(
    () => computeHashChainPrefix(file, file.size + 1),
    /valid source-file chunk boundary/
  );
});

test("empty source prefix uses the initial zero hash-chain state", async () => {
  const digest = await computeHashChainPrefix(new Blob([]), 0);
  assert.equal(toHex(digest), "0".repeat(64));
});
