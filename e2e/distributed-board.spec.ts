import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const DROP_ID = "blitz-share-anonymous-drop";

test("devices on the same network automatically share an anonymous drop", async ({ browser }) => {
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  const first = await firstContext.newPage();
  const second = await secondContext.newPage();

  try {
    await Promise.all([first.goto("/local"), second.goto("/local")]);
    await expect(first.getByText("Connected to local drop")).toBeVisible({ timeout: 30_000 });
    await expect(second.getByText("Connected to local drop")).toBeVisible({ timeout: 30_000 });
    await expect(first.getByText("Participants")).toHaveCount(0);
    await expect(second.getByText("Board invitation")).toHaveCount(0);

    const content = "Blitz Share anonymous local drop integration test.\\n";
    await first.locator('input[type="file"]').setInputFiles({
      name: "shared-test.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(content)
    });
    await expect(first.getByText("shared-test.txt")).toBeVisible();
    await expect(second.getByText("shared-test.txt")).toBeVisible({ timeout: 30_000 });

    const downloadPromise = second.waitForEvent("download");
    await second.getByRole("button", { name: "Download shared-test.txt" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("shared-test.txt");
    const downloaded = await readFile(await download.path() as string, "utf8");
    expect(downloaded).toBe(content);

    // A downloaded copy is kept locally and may serve later downloads.
    await expect.poll(() => second.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(`blitz-share-board-${id}`, { create: false });
      for await (const [entry] of directory.entries()) {
        if (entry.endsWith(".data")) return true;
      }
      return false;
    }, DROP_ID)).toBe(true);

    // Any connected device can remove the shared file.
    await second.getByRole("button", { name: "Remove shared-test.txt" }).click();
    await expect(first.getByText("Nothing here yet. Drop a file to share it with this network.")).toBeVisible();
    await expect(second.getByText("Nothing here yet. Drop a file to share it with this network.")).toBeVisible();

    await expect.poll(() => first.evaluate(async (id) => {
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
    }, DROP_ID)).toBe(false);
  } finally {
    await secondContext.close();
    await firstContext.close();
  }
});
