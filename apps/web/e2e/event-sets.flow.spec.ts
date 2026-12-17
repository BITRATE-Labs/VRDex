import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const fixture = JSON.parse(readFileSync(path.resolve("../../packages/api-contracts/tests/fixtures/event-sets.json"), "utf8"));
const recording = fixture.detail.set.recordings[0];

test("a billed artist can preview, publish, edit and withdraw their set @fixture", async ({ page }, info) => {
  test.setTimeout(100_000);
  const child = spawn(process.execPath, ["--conditions=import", "--import", "tsx", "tests/backend/helpers/event-sets-browser.ts"], {
    cwd: path.resolve("../.."), env: { ...process.env, FORCE_COLOR: undefined }, stdio: ["pipe", "pipe", "pipe"],
  });
  let seq = 0, stderr = "";
  type Reply = { id: number; ok: boolean; error?: { message: string }; result?: unknown };
  const errors: string[] = [];
  const pending = new Map<number, (reply: Reply) => void>();
  const published: unknown[] = [];
  page.on("pageerror", error => errors.push(error.message));
  child.stderr.on("data", data => { stderr += data; });
  createInterface({ input: child.stdout }).on("line", line => {
    const reply = JSON.parse(line) as Reply;
    if (!reply.ok) errors.push(reply.error?.message ?? "Backend error");
    pending.get(reply.id)?.(reply);
  });
  const send = (request: { type: string; name?: string; args?: unknown }) => new Promise<Reply>((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(Error("No fixture response " + stderr)); }, 15_000);
    pending.set(id, value => { clearTimeout(timer); pending.delete(id); resolve(value); });
    if (request.name === "eventSets:publish") published.push(request.args);
    child.stdin.write(JSON.stringify({ ...request, id }) + "\n");
  });
  const capture = async (step: string) => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.VRDEX_SET_CAPTURES) await page.screenshot({
      path: path.join(process.env.VRDEX_SET_CAPTURES, info.project.name + "-" + step + ".png"),
      scale: "css",
      style: "nextjs-portal { display: none !important; }",
    });
  };
  try {
    // A cold Convex fixture can take longer to boot than an individual query.
    // Do not expose the bridge until its isolated database is ready.
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error("Fixture startup timed out " + stderr)), 45_000);
      const exit = () => { clearTimeout(timeout); reject(Error("Fixture stopped " + stderr)); };
      child.once("exit", exit);
      pending.set(0, () => {
        child.off("exit", exit);
        clearTimeout(timeout);
        pending.delete(0);
        resolve();
      });
    });
    let visitor = false;
    let detailGate: Promise<void> | undefined;
    await page.exposeBinding("organizerCheckpoint", async (_source, request) => {
      if (!visitor || request.type !== "query") return send(request);
      if (request.name === "eventSets:getPublic") await detailGate;
      return send({ ...request, type: "visitor" });
    });
    const theme = info.project.name.includes("light") ? "light" : "dark";
    await page.addInitScript(value => localStorage.setItem("vrdex-theme", value), theme);
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.goto("/playwright/event-workspace?view=staff-public");
    const add = page.getByRole("button", { name: "Link recording for Noa" });
    await expect.poll(async () => errors.length || stderr ? errors.join(", ") + stderr : add.isVisible(), { timeout: 30_000 }).toBe(true);
    const enlarge = async () => {
      if (info.project.name.includes("zoom")) await page.addStyleTag({ content: "html { font-size:200% !important }" });
    };
    await enlarge();
    const lineup = page.getByRole("heading", { name: "Lineup", exact: true });
    const frame = () => lineup.evaluate(element => element.scrollIntoView({ block: "center" }));
    await frame();
    await expect(page.getByRole("button", { name: "Link recording for Ellis" })).toHaveCount(0);
    await capture("empty");
    const dialog = page.getByRole("dialog");
    const publish = dialog.getByRole("button", { name: "Publish" });
    const input = dialog.getByRole("textbox", { name: "Recording URL" });
    const files = dialog.getByLabel("Tracklist JSON", { exact: true });
    const paste = dialog.getByRole("button", { name: "Paste JSON" });
    const box = dialog.getByRole("textbox", { name: "Paste tracklist JSON" });
    const pasteText = (text: string) => box.evaluate((element, value) => {
      const data = new DataTransfer();
      data.setData("text/plain", value);
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: data });
      return element.dispatchEvent(event);
    }, text);
    const upload = (payload: unknown) => files.setInputFiles({ name: "set.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(payload)) });
    const exported = process.env.VRDEX_SET_TRACKLIST_FIXTURE;
    if (exported) expect(JSON.parse(readFileSync(exported, "utf8"))).toStrictEqual(recording.timeline);
    const validUpload = () => exported ? files.setInputFiles(exported) : upload(recording.timeline);
    await add.focus();
    await page.keyboard.press("Enter");
    await input.fill("https://soundcloud.com/example-artist/example-set/s-private");
    await expect(publish).toBeDisabled();
    await input.fill(recording.url);
    await upload({ ...recording.timeline, wav: "PRIVATE.wav" });
    await expect(dialog.getByRole("alert")).toHaveText("Invalid tracklist");
    await expect(publish).toBeDisabled();
    await expect(page.getByText("PRIVATE.wav")).toHaveCount(0);
    await validUpload();
    await expect(dialog.getByText("Signal Blue")).toHaveCount(2);
    await expect(publish).toBeEnabled();
    await expect.poll(() => dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await capture("review");
    await paste.click();
    await expect(box).toBeFocused();
    await expect(publish).toBeDisabled();
    await expect(box).toBeInViewport();
    await capture("paste");
    expect(await pasteText(JSON.stringify({ ...recording.timeline, wav: "PRIVATE.wav" }))).toBe(false);
    await expect(box).toHaveValue("");
    await expect(dialog.getByRole("alert")).toHaveText("Invalid tracklist");
    await expect(publish).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel paste" }).click();
    await expect(dialog.getByText("Signal Blue")).toHaveCount(2);
    await expect(publish).toBeEnabled();
    await publish.scrollIntoViewIfNeeded();
    await capture("confirm");
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    expect(published).toHaveLength(0);
    await add.click();
    await input.fill(recording.url + "?utm_source=demo");
    await paste.click();
    const json = exported ? readFileSync(exported, "utf8") : JSON.stringify(recording.timeline);
    await pasteText(" ".repeat(192 * 1024) + json);
    await expect(dialog.getByRole("alert")).toHaveText("Invalid tracklist");
    await expect(publish).toBeDisabled();
    expect(await pasteText(json)).toBe(false);
    await expect(paste).toBeFocused();
    await expect(box).toHaveCount(0);
    await expect(dialog.getByText("Night Tide")).toBeVisible();
    await publish.click();
    await expect(dialog).toHaveCount(0);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ recording: { timeline: recording.timeline } });
    await expect(page.getByRole("link", { name: /Noa.*SoundCloud/ })).toBeFocused();
    expect(JSON.stringify(published)).not.toMatch(/PRIVATE|utm_source|wav/);
    const saved = (await send({ type: "readback" })).result as { set: { id: string } };
    expect(saved.set.id).toBeTruthy();
    expect(saved.set).toMatchObject({ recordings: [{ timeline: recording.timeline }] });
    const anchor = "#set-" + saved.set.id;
    await expect(page.locator(anchor)).toContainText("Noa");
    visitor = true;
    await page.reload();
    await enlarge();
    const link = page.getByRole("link", { name: /Noa.*SoundCloud/ });
    await expect(link).toHaveAttribute("href", recording.url);
    await expect(page.getByRole("link", { name: "Ellis", exact: true })).toHaveAttribute("href", "/ellis");
    await expect(page.getByRole("button", { name: /(?:Edit|Remove|Link) recording/ })).toHaveCount(0);
    await page.evaluate(hash => { location.hash = hash; }, anchor);
    await expect(page.locator("li:target")).toContainText("Ellis");
    await expect(page.locator("li:target")).toBeInViewport();
    await capture("public");
    await page.getByRole("button", { name: "Tracklist for Noa" }).click();
    await expect(dialog.getByText("Night Tide")).toBeVisible();
    await expect(dialog.getByText("Signal Blue")).toHaveCount(2);
    await capture("tracks");
    await dialog.getByRole("button", { name: "Close" }).click();

    // Hold the visitor's first detail read while the artist replaces both fields on the same ID.
    const gate = Promise.withResolvers<void>();
    detailGate = gate.promise;
    await page.reload();
    await enlarge();
    await page.getByRole("button", { name: "Tracklist for Noa" }).click();
    await expect(dialog.getByRole("status")).toBeVisible();
    const updatedUrl = "https://soundcloud.com/example-artist/updated-set";
    try {
      const updated = await send({ type: "mutation", name: "eventSets:publish", args: {
        ...(published[0] as object), expectedVersion: 1,
        recording: { url: updatedUrl, timeline: { ...recording.timeline,
          entries: [{ label: "Second Cut", start: 0, end: recording.timeline.frames }] } },
      } });
      expect(updated.result).toMatchObject({ version: 2 });
    } finally {
      detailGate = undefined;
      gate.resolve();
    }
    await expect(dialog.getByText("Second Cut")).toBeVisible();
    await expect(dialog.getByText(updatedUrl, { exact: true })).toBeVisible();
    await expect(dialog.getByText(recording.url, { exact: true })).toHaveCount(0);
    await expect(dialog.getByText("Night Tide")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    visitor = false;
    await page.reload();
    await enlarge();
    const edit = page.getByRole("button", { name: "Edit recording for Noa" });
    await expect(edit).toBeVisible();
    await frame();
    await capture("owner");
    await edit.click();
    await expect(input).toHaveValue(updatedUrl);
    await expect(dialog.getByText("Second Cut")).toBeVisible();
    await paste.click();
    await box.fill(json);
    await expect(box).toHaveCount(0);
    await expect(dialog.getByText("Signal Blue")).toHaveCount(2);
    await dialog.getByRole("button", { name: "Clear tracklist" }).click();
    await publish.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Tracklist for Noa" })).toHaveCount(0);
    const remove = page.getByRole("button", { name: "Remove recording for Noa" });
    await remove.click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(link).toBeVisible();
    await remove.click();
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(add).toBeFocused();
    await expect(link).toHaveCount(0);
    expect((await send({ type: "readback" })).result).toMatchObject({ set: { recordings: [] } });
    expect(errors, stderr).toEqual([]);
  } finally {
    child.stdin.end();
    child.kill();
  }
});
