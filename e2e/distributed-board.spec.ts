import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const DROP_ID = "blitz-share-anonymous-drop";

test("devices on the same network automatically share an anonymous drop", async ({ browser }) => {
  const firstContext = await browser.newContext();
  const secondContext = await browser.newContext();
  const thirdContext = await browser.newContext();
  const first = await firstContext.newPage();
  const second = await secondContext.newPage();
  const third = await thirdContext.newPage();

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
    await expect(second.getByText("shared-test.txt", { exact: true })).toBeVisible({ timeout: 30_000 });

    const downloadPromise = second.waitForEvent("download");
    await second.getByRole("button", { name: "Download shared-test.txt" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("shared-test.txt");
    const downloaded = await readFile(await download.path() as string, "utf8");
    expect(downloaded).toBe(content);

    // A device joining after the drop has been active for a while must establish
    // its own peer session and download from an already-connected replica.
    await first.waitForTimeout(60_000);
    await third.goto("/local");
    await expect(third.getByText("Connected to local drop")).toBeVisible({ timeout: 30_000 });
    await expect(third.getByText("shared-test.txt", { exact: true })).toBeVisible({ timeout: 30_000 });
    const lateDownloadPromise = third.waitForEvent("download");
    await third.getByRole("button", { name: "Download shared-test.txt" }).click();
    const lateDownload = await lateDownloadPromise;
    expect(lateDownload.suggestedFilename()).toBe("shared-test.txt");
    const lateDownloaded = await readFile(await lateDownload.path() as string, "utf8");
    expect(lateDownloaded).toBe(content);

    // The late-joining peer must also be able to publish a file and stream it
    // back to an already-connected participant (not just view/download).
    const thirdUpload = "Uploaded by the late-joining third device.";
    await third.locator('input[type="file"]').setInputFiles({
      name: "third-device-upload.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(thirdUpload)
    });
    await expect(third.getByText("third-device-upload.txt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(first.getByText("third-device-upload.txt", { exact: true })).toBeVisible({ timeout: 30_000 });
    const reverseDownloadPromise = first.waitForEvent("download");
    await first.getByRole("button", { name: "Download third-device-upload.txt" }).click();
    const reverseDownload = await reverseDownloadPromise;
    expect(reverseDownload.suggestedFilename()).toBe("third-device-upload.txt");
    const reverseDownloaded = await readFile(await reverseDownload.path() as string, "utf8");
    expect(reverseDownloaded).toBe(thirdUpload);

    await expect(first.getByText("The peer-to-peer data channel reported an error.")).toHaveCount(0);

    // A downloaded copy is kept locally and may serve later downloads. is kept locally and may serve later downloads.
    await expect.poll(() => second.evaluate(async (id) => {
      const root = await navigator.storage.getDirectory();
      const directory = await root.getDirectoryHandle(`blitz-share-board-${id}`, { create: false });
      for await (const [entry] of directory.entries()) {
        if (entry.endsWith(".data")) return true;
      }
      return false;
    }, DROP_ID)).toBe(true);

    // Any connected device can remove files uploaded by any other participant.
    await third.getByRole("button", { name: "Remove third-device-upload.txt" }).click();
    await expect(first.getByText("third-device-upload.txt", { exact: true })).toHaveCount(0);
    await second.getByRole("button", { name: "Remove shared-test.txt" }).click();
    await expect(first.getByText("Nothing here yet. Drop a file to share it with this network.")).toBeVisible();
    await expect(second.getByText("Nothing here yet. Drop a file to share it with this network.")).toBeVisible();
    await expect(third.getByText("Nothing here yet. Drop a file to share it with this network.")).toBeVisible();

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
    await thirdContext.close();
    await secondContext.close();
    await firstContext.close();
  }
});
