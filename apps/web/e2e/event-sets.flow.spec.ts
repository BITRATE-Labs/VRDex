import { expect, test, type Page } from "@playwright/test";
import { makeFunctionReference as ref } from "convex/server";
import { require as tsxRequire } from "tsx/cjs/api";
import { readFileSync } from "node:fs";
import path from "node:path";
import { recording } from "../../../packages/api-contracts/tests/fixtures/event-sets";

const { timeline, url } = recording;

// Use one CommonJS transform for the fixture, Convex schema and ESM contract sources.
const loadFixture = (): typeof import("../../../tests/backend/helpers/event-sets-fixture") =>
  tsxRequire("../../../tests/backend/helpers/event-sets-fixture.ts", __filename);

test("Selecta shows a current listing and leaves the lineup intact on withdrawal @flow @fixture", async ({ page }, info) => {
  test.setTimeout(100_000);
  const { fixture, slug } = loadFixture();
  const f = await fixture({ bindOutput: false });
  const endAt = f.now + 180_000;
  await f.patch(f.eventId, { watchSurfaceEnabled: false });
  await f.patch(f.duoId, { endAt });
  const staffPublic = await f.t.query(ref<"query">("events:getPublicBySlug"), { slug });
  const room = { id: "ab12cd".padEnd(64, "0"), code: "JI2134", name: "Open decks", dj: "Room operator" };
  const credit = { eventId: f.eventId, setId: f.duoId, artistId: f.noa.id, expectedSlotUpdatedAt: f.now };
  let linked = false, available = true, pickerReady = false, delayed = false;
  await page.clock.install({ time: f.now });
  await page.route(`**/api/event-live/${slug}/selecta`, async route => {
    const now = await page.evaluate(() => Date.now());
    await route.fulfill({ json: available ? [
      { id: room.id, listeners: 0, ref: "link", setId: f.duoId, expiresAt: now + 15_000 },
    ] : [] });
  });
  await page.exposeBinding("organizerCheckpoint", async (_, { type, name, args }) => {
    const reply = (result: unknown) => ({ ok: true, result });
    if (type === "snapshot") return reply({ staffPublic });
    if (name === "eventSetRooms:forLineup") {
      const controls = linked && !delayed ? { ref: "link", removalRef: "link", editors: [] }
        : { expectedSlotUpdatedAt: f.now, editors: [
          { artistId: f.noa.id, label: "Noa" }, { artistId: f.ellis.id, label: "Ellis" },
        ] };
      return reply({ eventId: f.eventId, endAt, rows: [
        { setId: f.duoId, startAt: f.now - 1_000, endAt, ...controls },
      ] });
    }
    if (name === "eventSetRooms:choices") return pickerReady ? reply([room]) : { ok: false, error: { message: "Unavailable" } };
    if (name === "eventSetRooms:attach") {
      expect(args).toEqual({ ...credit, code: room.code, expectedId: room.id });
      linked = true;
      return reply(null);
    }
    if (name === "eventSetRooms:remove") {
      expect(args).toEqual({ ref: "link" });
      linked = false;
      return reply(null);
    }
    return reply(await f.t.query(ref<"query">(name), args));
  });
  await page.goto("/playwright/event-workspace?view=staff-public");
  const row = page.locator("#set-" + f.duoId);
  const add = row.getByRole("button", { name: "Link Selecta room for Noa" });
  const listen = row.getByRole("link", { name: /Listen in Selecta/ });
  const capture = async (name: string, width: number) => {
    await page.setViewportSize({ width, height: 860 });
    await expect.poll(() => row.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await info.attach(`selecta-${name}-${width}`, { body: await row.screenshot({ scale: "css" }), contentType: "image/png" });
  };
  // A manager must be able to tell the two credits apart before opening the picker.
  await page.setViewportSize({ width: 320, height: 860 });
  const largeText = await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  const buttons = row.getByRole("button", { name: /^Link Selecta room for / });
  await expect(buttons).toHaveText(["Link Selecta · Noa", "Link Selecta · Ellis"]);
  await expect.poll(() => buttons.evaluateAll(items => items.every(button =>
    [button, ...button.querySelectorAll("span")].every(el => el.scrollWidth <= el.clientWidth + 1),
  ))).toBe(true);
  await capture("credits", 320);
  await largeText.evaluate(el => { el.parentNode?.removeChild(el); });
  await add.click();
  await expect(row.getByRole("alert")).toHaveText("Room unavailable");
  await expect(row.getByText("No public rooms")).toHaveCount(0);
  pickerReady = true;
  await row.getByRole("button", { name: "Refresh" }).click();
  const input = row.getByLabel(/Public room/);
  await input.fill("AB12CD".padEnd(20, "0"));
  await expect(input).toHaveValue("");
  const save = row.getByRole("button", { name: "Link room", exact: true });
  await expect(save).toBeDisabled();
  await input.fill("ab12cd");
  await expect(save).toBeDisabled();
  await input.fill("ji2134");
  await expect(save).toBeEnabled();
  await capture("picker", 320);
  await save.click();
  await expect(listen).toHaveAttribute("target", "_blank");
  await expect(listen).toHaveAttribute("href", "https://selecta.basicbit.net/#listen=" + room.id);
  await expect(listen).toHaveAttribute("rel", "noopener noreferrer");
  await expect(listen).toHaveAccessibleName("Listen in Selecta 0 listening in this room");
  await expect(row).not.toContainText(room.name);
  await expect(row).not.toContainText(room.dj);
  await capture("linked", 375);
  await capture("linked", 840);
  available = false;
  await page.clock.fastForward(10_000);
  await expect(listen).toHaveCount(0);
  await expect(row.getByRole("link", { name: "Noa", exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Remove Selecta room" }).click();
  await expect(add).toBeEnabled();

  // The action can finish before the lineup subscription catches up.
  delayed = true;
  await add.click();
  await input.fill(room.code);
  await save.click();
  await expect(add).toBeEnabled();
  await expect(add).toHaveText("Link Selecta · Noa");
  expect(linked).toBe(true);
});

async function overlappingRooms(page: Page, firstDuration: number) {
  const { fixture, slug } = loadFixture();
  const f = await fixture({ bindOutput: false });
  await f.patch(f.eventId, { watchSurfaceEnabled: false });
  const startAt = f.now + 60_000, endAt = startAt + 120_000;
  const rows = [
    { setId: f.duoId, ref: "first", editors: [], startAt, endAt: startAt + firstDuration },
    { setId: f.soloId, ref: "second", editors: [], startAt, endAt },
  ];
  const staffPublic = await f.t.query(ref<"query">("events:getPublicBySlug"), { slug });
  await page.clock.install({ time: f.now });
  await page.exposeBinding("organizerCheckpoint", async (_, { type, name, args }) => {
    if (type === "snapshot") return { ok: true, result: { staffPublic } };
    if (name === "eventSetRooms:forLineup") return { ok: true, result: { eventId: f.eventId, rows, endAt } };
    return { ok: true, result: await f.t.query(ref<"query">(name), args) };
  });
  const link = (setId: string) => page.locator("#set-" + setId).getByRole("link", { name: /Listen in Selecta/ });
  const open = async () => {
    await page.goto("/playwright/event-workspace?view=staff-public");
    await expect(page.locator("#set-" + f.duoId)).toBeVisible();
    await page.clock.pauseAt(startAt + 100);
    await expect(link(f.duoId)).toBeVisible();
    await expect(link(f.soloId)).toBeVisible();
  };
  return { slug, rows, startAt, open, first: link(f.duoId), second: link(f.soloId) };
}

test("Selecta expires overlapping rooms separately while the next read is pending @flow @fixture", async ({ page }) => {
  const { slug, rows, startAt, open, first, second } = await overlappingRooms(page, 6_000);
  const gate = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(`**/api/event-live/${slug}/selecta`, async route => {
    if (++requests > 1) await gate.promise;
    await route.fulfill({ json: rows.map(({ ref, setId }, i) => ({
      ref, setId, id: String(i).repeat(64), listeners: i, expiresAt: startAt + (i ? 12_000 : 5_000),
    })) });
  });
  try {
    await open();
    await page.evaluate(() => {
      for (let i = 0; i < 5; i++) {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("online"));
      }
    });
    await page.clock.fastForward(5_000);
    await expect(first).toHaveCount(0);
    await expect(second).toBeVisible();
    await page.clock.fastForward(1_000);
    await expect(second).toBeVisible();
    expect(requests).toBe(1);
    await page.clock.fastForward(4_000);
    await expect.poll(() => requests).toBe(2);
    await expect(second).toBeVisible();
    await page.clock.fastForward(2_000);
    await expect(second).toHaveCount(0);
  } finally {
    gate.resolve();
  }
});

test("Selecta honors a pending rate limit when an overlapping set ends @flow @fixture", async ({ page }) => {
  const { slug, rows, open, first, second } = await overlappingRooms(page, 11_000);
  const gate = Promise.withResolvers<void>();
  let requests = 0;
  await page.route(`**/api/event-live/${slug}/selecta`, async route => {
    if (++requests === 2) {
      await gate.promise;
      return route.fulfill({ status: 429, headers: { "Retry-After": "35" }, json: [] });
    }
    const now = await page.evaluate(() => Date.now());
    await route.fulfill({ json: rows.filter(row => row.endAt > now).map(({ ref, setId, endAt }) => ({
      ref, setId, id: "a".repeat(64), listeners: 0, expiresAt: Math.min(endAt, now + 15_000),
    })) });
  });
  try {
    await open();
    await page.clock.fastForward(10_000);
    await expect.poll(() => requests).toBe(2);
    await page.clock.fastForward(1_000);
    await expect(first).toHaveCount(0);
    await expect(second).toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(second).toHaveCount(0);
  await page.clock.fastForward(34_000);
  expect(requests).toBe(2);
  await page.clock.fastForward(1_000);
  await expect(second).toBeVisible();
  expect(requests).toBe(3);
});

test("a billed artist can preview, publish, edit and withdraw their set @fixture", async ({ page }, info) => {
  test.setTimeout(100_000);
  const { fixture, slug } = loadFixture();
  const f = await fixture({ bindOutput: false });
  await f.patch(f.eventId, { watchSurfaceEnabled: false, endAt: f.now - 1_000 });
  const artist = f.as(f.noa);
  const errors: string[] = [];
  const published: unknown[] = [];
  let visitor = false;
  let detailGate: Promise<void> | undefined;
  const queries = new Set(["eventSetRooms:forLineup", "eventSets:forLineup", "eventSets:getPublic", "eventSets:publicOnAir", "events:getPublicBySlug",
    "events:getHostAccess", "eventCorrections:getEventContributionAccess", "eventCorrections:getEventReportAccess"]);
  const mutations = new Set(["eventSets:publish", "eventSets:remove", "eventSets:allow"]);
  async function connect(tab: Page, viewer: typeof artist) {
    tab.on("pageerror", error => errors.push(error.message));
    await tab.exposeBinding("organizerCheckpoint", async (_, { type, name, args }) => {
      try {
        if (type === "snapshot") {
          const staffPublic = await f.t.query(ref<"query">("events:getPublicBySlug"), { slug });
          return { ok: true, result: { staffPublic } };
        }
        if (type === "query" && queries.has(name)) {
          const actor = visitor ? f.t : viewer;
          if (visitor && name === "eventSets:getPublic") await detailGate;
          return { ok: true, result: await actor.query(ref<"query">(name), args) };
        }
        if (!visitor && type === "mutation" && mutations.has(name)) {
          if (name === "eventSets:publish") published.push(args);
          return { ok: true, result: await viewer.mutation(ref<"mutation">(name), args) };
        }
        throw Error("Unexpected fixture request " + name);
      } catch (error) {
        errors.push(String(error));
        throw error;
      }
    });
  }
  await connect(page, artist);
  const capture = async (step: string, tab = page) => {
    await expect.poll(() => tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.VRDEX_SET_CAPTURES) await tab.screenshot({
      path: path.join(process.env.VRDEX_SET_CAPTURES, info.project.name + "-" + step + ".png"),
      scale: "css",
      style: "nextjs-portal { display: none !important; }",
    });
  };
  const theme = info.project.name.includes("light") ? "light" : "dark";
  await page.context().addInitScript(value => localStorage.setItem("vrdex-theme", value), theme);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.goto("/playwright/event-workspace?view=staff-public");
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  const add = button("Link recording for Noa");
  const tracks = button("Tracklist for Noa");
  const link = page.getByRole("link", { name: /Noa.*SoundCloud/ });
  await expect.poll(async () => errors.length ? errors.join(", ") : add.isVisible(), { timeout: 30_000 }).toBe(true);
  const enlarge = async (tab = page) => {
    if (info.project.name.includes("zoom")) await tab.addStyleTag({ content: "html { font-size:200% !important }" });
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
  const saved = (await f.detail())!;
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
    const updated = await artist.mutation(ref<"mutation">("eventSets:publish"), {
      ...(published[0] as object), expectedVersion: 1,
      recording: { url: updatedUrl, timeline: { ...timeline,
        entries: [{ label: "Second Cut", start: 0, end: timeline.frames }] } },
    });
    expect(updated).toMatchObject({ version: 2 });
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
  expect(await f.detail()).toMatchObject({ set: { recordings: [] } });

  await artist.mutation(ref<"mutation">("eventSets:publish"), { ...f.duoCredit(), recording, expectedVersion: 4 });
  const manager = await page.context().newPage();
  await connect(manager, f.as(f.club));
  await manager.goto(page.url());
  await enlarge(manager);
  await manager.getByRole("button", { name: "Remove recording for Noa" }).click();
  const block = manager.getByRole("button", { name: "Remove & block" });
  await expect(block).toBeVisible();
  await capture("moderator-block", manager);
  await block.click();
  const allow = manager.getByRole("button", { name: /Allow recording.*Noa/ });
  await expect(allow).toBeFocused();
  await expect(manager.getByRole("link", { name: /Noa.*SoundCloud/ })).toHaveCount(0);
  await capture("moderator-paused", manager);
  await allow.press("Enter");
  await expect(allow).toHaveCount(0);
  await expect(manager.locator(anchor)).toBeFocused();
  await reload();
  await expect(add).toBeVisible();
  await expect(link).toHaveCount(0);
  expect(errors).toEqual([]);
});
