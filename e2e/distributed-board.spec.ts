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

    const downloadPromise = member.waitForEvent("download");
    await member.getByRole("button", { name: "Download shared-test.txt" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("shared-test.txt");
    const downloaded = await readFile(await download.path() as string, "utf8");
    expect(downloaded).toBe(content);

    await member.getByRole("button", { name: "Remove shared-test.txt" }).click();
    await expect(owner.getByText("shared-test.txt")).toHaveCount(0);
    await expect(member.getByText("shared-test.txt")).toHaveCount(0);
  } finally {
    await memberContext.close();
    await ownerContext.close();
  }
});
