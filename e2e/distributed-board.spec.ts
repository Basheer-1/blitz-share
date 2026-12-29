import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("two equal peers share, replicate, download, and remove a file", async ({ browser }) => {
  const ownerContext = await browser.newContext();
  const memberContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  const member = await memberContext.newPage();

  try {
    await owner.goto("/local");
    await owner.getByLabel("Your display name").fill("Owner");
    await owner.getByRole("button", { name: "Create shared board" }).click();
    await expect(owner.getByText("Connected to shared board")).toBeVisible();

    const invitation = await owner.locator("p.break-all").innerText();
    expect(invitation).toContain("board=");
    expect(invitation).toContain("boardToken=");

    await member.goto(invitation);
    await member.getByLabel("Your display name").fill("Member");
    await member.getByRole("button", { name: "Join shared board" }).click();
    await expect(owner.getByText("2 connected")).toBeVisible();
    await expect(member.getByText("2 connected")).toBeVisible();

    const content = "Blitz Share browser-to-browser integration test.\n";
    await owner.locator('input[type="file"]').setInputFiles({
      name: "shared-test.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(content)
    });
    await expect(owner.getByText("shared-test.txt")).toBeVisible();
    await expect(member.getByText("shared-test.txt")).toBeVisible();

    await expect(member.getByRole("heading", { name: "Store a shared copy?" })).toBeVisible({ timeout: 60_000 });
    await member.getByRole("button", { name: "Accept" }).click();
    await expect(owner.getByText("2 online copies")).toBeVisible({ timeout: 60_000 });
    await expect(member.getByText("2 online copies")).toBeVisible({ timeout: 60_000 });

    // Simulate a damaged OPFS replica. A download request must withdraw it and repair it from the owner.
    const boardId = new URL(invitation).searchParams.get("board");
    expect(boardId).toBeTruthy();
    const fileId = await member.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(`blitz-share-board-${id}`, { create: false });
      for await (const [entry] of directory.entries()) {
        if (entry.endsWith(".json")) return entry.slice(0, -5);
      }
      return null;
    }, boardId as string);
    expect(fileId).toBeTruthy();
    await member.evaluate(async ({ id, file }) => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(`blitz-share-board-${id}`, { create: false });
      const handle = await directory.getFileHandle(`${file}.data`, { create: false });
      const writable = await handle.createWritable();
      await writable.write(new TextEncoder().encode("corrupt"));
      await writable.close();
    }, { id: boardId as string, file: fileId as string });

    await member.getByRole("button", { name: "Download shared-test.txt" }).click();
    await expect.poll(() => member.evaluate(async ({ id, file }) => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(`blitz-share-board-${id}`, { create: false });
      const handle = await directory.getFileHandle(`${file}.data`, { create: false });
      return (await handle.getFile()).size;
    }, { id: boardId as string, file: fileId as string })).toBe(Buffer.byteLength(content));
    await expect(member.getByText("2 online copies")).toBeVisible({ timeout: 60_000 });

    const downloadPromise = member.waitForEvent("download");
    await member.getByRole("button", { name: "Download shared-test.txt" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("shared-test.txt");
    const downloaded = await readFile(await download.path() as string, "utf8");
    expect(downloaded).toBe(content);

    // The original uploader leaves with its copy; the other equal peer removes the file.
    await owner.goto("about:blank");
    await expect(member.getByText("1 connected")).toBeVisible();
    await member.getByRole("button", { name: "Remove shared-test.txt" }).click();
    await expect(member.getByText("No files yet. Upload the first file to this board.")).toBeVisible();

    // The original uploader rejoins with stale OPFS bytes; the tombstone must win.
    await owner.goto(invitation);
    await expect(owner.getByRole("button", { name: "Join shared board" })).toBeVisible();
    await owner.getByRole("button", { name: "Join shared board" }).click();
    await expect(owner.getByText("No files yet. Upload the first file to this board.")).toBeVisible();
    const boardId = new URL(invitation).searchParams.get("board");
    expect(boardId).toBeTruthy();
    await expect.poll(() => owner.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory();
      try {
        const directory = await root.getDirectoryHandle(`blitz-share-board-${id}`, { create: false });
        for await (const [entry] of directory.entries()) {
          if (entry.endsWith(".data") || entry.endsWith(".json")) return true;
        }
      } catch {
        return false;
      }
      return false;
    }, boardId as string)).toBe(false);
  } finally {
    await memberContext.close();
    await ownerContext.close();
  }
});
