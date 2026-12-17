import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const fixture = JSON.parse(readFileSync(path.resolve("../../packages/api-contracts/tests/fixtures/event-sets.json"), "utf8"));
const { timeline, url } = fixture.detail.set.recordings[0];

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
  function receive(id: number) {
    const { promise, resolve, reject } = Promise.withResolvers<Reply>();
    const stopped = () => reject(Error("Fixture stopped " + stderr));
    const timeout = id ? "No fixture response " : "Fixture startup timed out ";
    const timer = setTimeout(() => reject(Error(timeout + stderr)), id ? 15_000 : 45_000);
    if (!id) child.once("exit", stopped);
    pending.set(id, resolve);
    return promise.finally(() => {
      clearTimeout(timer);
      child.off("exit", stopped);
      pending.delete(id);
    });
  }
  const send = (request: { type: string; name?: string; args?: unknown }) => {
    const id = ++seq;
    const reply = receive(id);
    if (request.name === "eventSets:publish") published.push(request.args);
    child.stdin.write(JSON.stringify({ ...request, id }) + "\n");
    return reply;
  };
  const capture = async (step: string) => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.VRDEX_SET_CAPTURES) await page.screenshot({
      path: path.join(process.env.VRDEX_SET_CAPTURES, info.project.name + "-" + step + ".png"),
      scale: "css",
      style: "nextjs-portal { display: none !important; }",
    });
  };
  try {
    // A cold database gets a longer timeout for its initial ready message.
    await receive(0);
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
    const button = (name: string | RegExp) => page.getByRole("button", { name });
    const add = button("Link recording for Noa");
    const tracks = button("Tracklist for Noa");
    const link = page.getByRole("link", { name: /Noa.*SoundCloud/ });
    await expect.poll(async () => errors.length || stderr ? errors.join(", ") + stderr : add.isVisible(), { timeout: 30_000 }).toBe(true);
    const enlarge = async () => {
      if (info.project.name.includes("zoom")) await page.addStyleTag({ content: "html { font-size:200% !important }" });
    };
    const reload = async () => {
      await page.reload();
      await enlarge();
    };
    await enlarge();
    const lineup = page.getByRole("heading", { name: "Lineup", exact: true });
    const frame = () => lineup.evaluate(element => element.scrollIntoView({ block: "center" }));
    await frame();
    await expect(button("Link recording for Ellis")).toHaveCount(0);
    await capture("empty");
    const dialog = page.getByRole("dialog");
    const action = (name: string) => dialog.getByRole("button", { name });
    const publish = action("Publish");
    const close = action("Close");
    const input = dialog.getByRole("textbox", { name: "Recording URL" });
    const files = dialog.getByLabel("Tracklist JSON", { exact: true });
    const paste = action("Paste JSON");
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
    const json = exported ? readFileSync(exported, "utf8") : JSON.stringify(timeline);
    if (exported) expect(JSON.parse(json)).toStrictEqual(timeline);
    const privateTracklist = { ...timeline, wav: "PRIVATE.wav" };
    const signalBlue = dialog.getByText("Signal Blue");
    const nightTide = dialog.getByText("Night Tide");
    async function expectInvalidTracklist() {
      await expect(dialog.getByRole("alert")).toHaveText("Invalid tracklist");
      await expect(publish).toBeDisabled();
    }
    async function expectValidTracklist() {
      await expect(signalBlue).toHaveCount(2);
      await expect(publish).toBeEnabled();
    }

    await add.focus();
    await page.keyboard.press("Enter");
    await input.fill(url + "/s-private");
    await expect(publish).toBeDisabled();
    await input.fill(url);
    await upload(privateTracklist);
    await expectInvalidTracklist();
    await expect(page.getByText("PRIVATE.wav")).toHaveCount(0);
    if (exported) await files.setInputFiles(exported);
    else await upload(timeline);
    await expectValidTracklist();
    await expect.poll(() => dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await capture("review");
    await paste.click();
    await expect(box).toBeFocused();
    await expect(publish).toBeDisabled();
    await expect(box).toBeInViewport();
    await capture("paste");
    expect(await pasteText(JSON.stringify(privateTracklist))).toBe(false);
    await expect(box).toHaveValue("");
    await expectInvalidTracklist();
    await action("Cancel paste").click();
    await expectValidTracklist();
    await publish.scrollIntoViewIfNeeded();
    await capture("confirm");
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
    expect(published).toHaveLength(0);
    await add.click();
    await input.fill(url + "?utm_source=demo");
    await paste.click();
    await pasteText(" ".repeat(192 * 1024) + json);
    await expectInvalidTracklist();
    expect(await pasteText(json)).toBe(false);
    await expect(paste).toBeFocused();
    await expect(box).toHaveCount(0);
    await expect(nightTide).toBeVisible();
    await publish.click();
    await expect(dialog).toHaveCount(0);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({ recording: { timeline } });
    await expect(link).toBeFocused();
    expect(JSON.stringify(published)).not.toMatch(/PRIVATE|utm_source|wav/);
    const saved = (await send({ type: "readback" })).result as { set: { id: string } };
    expect(saved.set.id).toBeTruthy();
    expect(saved.set).toMatchObject({ recordings: [{ timeline }] });
    const anchor = "#set-" + saved.set.id;
    await expect(page.locator(anchor)).toContainText("Noa");
    visitor = true;
    await reload();
    await expect(link).toHaveAttribute("href", url);
    await expect(page.getByRole("link", { name: "Ellis", exact: true })).toHaveAttribute("href", "/ellis");
    await expect(button(/(?:Edit|Remove|Link) recording/)).toHaveCount(0);
    await page.evaluate(hash => { location.hash = hash; }, anchor);
    const target = page.locator("li:target");
    await expect(target).toContainText("Ellis");
    await expect(target).toBeInViewport();
    await capture("public");
    await tracks.click();
    await expect(nightTide).toBeVisible();
    await expect(signalBlue).toHaveCount(2);
    await capture("tracks");
    await close.click();

    // Hold the visitor's first detail read while the artist replaces both fields on the same ID.
    const gate = Promise.withResolvers<void>();
    detailGate = gate.promise;
    await reload();
    await tracks.click();
    await expect(dialog.getByRole("status")).toBeVisible();
    const updatedUrl = "https://soundcloud.com/example-artist/updated-set";
    try {
      const updated = await send({ type: "mutation", name: "eventSets:publish", args: {
        ...(published[0] as object), expectedVersion: 1,
        recording: { url: updatedUrl, timeline: { ...timeline,
          entries: [{ label: "Second Cut", start: 0, end: timeline.frames }] } },
      } });
      expect(updated.result).toMatchObject({ version: 2 });
    } finally {
      detailGate = undefined;
      gate.resolve();
    }
    await expect(dialog.getByText("Second Cut")).toBeVisible();
    await expect(dialog.getByText(updatedUrl, { exact: true })).toBeVisible();
    await expect(dialog.getByText(url, { exact: true })).toHaveCount(0);
    await expect(nightTide).toHaveCount(0);
    await close.click();
    visitor = false;
    await reload();
    const edit = button("Edit recording for Noa");
    await expect(edit).toBeVisible();
    await frame();
    await capture("owner");
    await edit.click();
    await expect(input).toHaveValue(updatedUrl);
    await expect(dialog.getByText("Second Cut")).toBeVisible();
    await paste.click();
    await box.fill(json);
    await expect(box).toHaveCount(0);
    await expect(signalBlue).toHaveCount(2);
    await action("Clear tracklist").click();
    await publish.click();
    await expect(dialog).toHaveCount(0);
    await expect(tracks).toHaveCount(0);
    const remove = button("Remove recording for Noa");
    await remove.click();
    await action("Cancel").click();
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
