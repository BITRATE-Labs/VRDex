import assert from "node:assert/strict";
import { it } from "node:test";
import { acceptIntakeSuggestion, rebaseIntakeSuggestions, rebaseIntakeTimes } from "../../apps/web/src/lib/calendar/event-intake-suggestions";
import { EventIntakePatchSchema, heldImportTimeTba, selectEventLocalTime, type EventIntakePatch } from "../../packages/api-contracts/src/event-intake";
import { normalizeIntakePublication } from "../../convex/_eventContributionPreflight";
import { heldUpdatePatch, promoteHeldFields } from "../../convex/_eventIntakeHeld";
import { intakeSchedule } from "../../convex/_eventInventory";
import { DAY, evidence, setupHeldIntake } from "./_heldIntakeFixture";

setupHeldIntake();

const importDate = "2027-07-20";
const day = (offset: number) => new Date(Date.parse(`${importDate}T00:00:00Z`) + offset * DAY).toISOString().slice(0, 10);
const instant = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`);
const local = (time: string) => ({ time, dayOffset: 0 });
const STAFF_START = "22:30";
const IMPORTED = { start: "22:00", end: "23:30", doors: "21:00", lineupStart: "22:00", lineupEnd: "23:00" };
const ACCEPT = "accept";
// A date in [X-7, X+1] is where a pending clock's offset survives translation, so nothing else marks the move.
const moves: Array<[string, Array<string | null>]> = [
  ["stays", []], ["a day later", [day(1)]], ["a week earlier", [day(-7)]], ["two days later", [day(2)]], ["eight days earlier", [day(-8)]],
  ["there and back", [day(1), importDate]], ["on and on", [day(1), day(3)]], ["cleared and re-entered", [null, day(1)]], ["taken back by Accept", [day(1), ACCEPT]],
];
const accept = (fields: EventIntakePatch) => acceptIntakeSuggestion({ fields, acceptance: { key: "eventDate", proposalDate: fields.tentative?.eventDate } }) ?? fields;
// The Date input, or Starts when a start is saved: that one moves the date and keeps the start on it.
const move = (fields: EventIntakePatch, date: string | null) => rebaseIntakeSuggestions({ ...rebaseIntakeTimes(fields, fields.eventDate, date), start: fields.start }, fields.eventDate, true);

type ClockName = keyof typeof IMPORTED;
type ClockTimes = Partial<Record<ClockName, number>>;
type Scenario = {
  accepted: boolean;
  moved: string;
  steps: Array<string | null>;
  staffStart: boolean;
  clocks: Record<ClockName, boolean>;
};

const names = Object.keys(IMPORTED) as ClockName[];

function* scheduleCases(): Generator<Scenario> {
  for (const accepted of [false, true]) {
    for (const [moved, steps] of moves) {
      // Starts has no way to clear the date.
      const savedStarts = steps.includes(null) ? [false] : [false, true];
      for (const staffStart of savedStarts) {
        for (let bits = 0; bits < 16; bits++) {
          const [start, end, doors, lineup] = [0, 1, 2, 3].map(bit => Boolean(bits & (1 << bit)));
          const clocks = { start, end, doors, lineupStart: lineup, lineupEnd: lineup };
          yield { accepted, moved, steps, staffStart, clocks };
        }
      }
    }
  }
}

function describeSchedule({ accepted, moved, staffStart, clocks }: Scenario) {
  const { start, end, doors, lineupStart: lineup } = clocks;
  const imported = [start && "start", end && "end", doors && "doors", lineup && "lineup"].filter(Boolean).join("+");
  return `${accepted ? "accepted" : "pending"} date, ${moved}, ${staffStart ? "saved" : "no"} start, import ${imported || "none"}`;
}

function savedFields({ accepted, clocks, staffStart, steps }: Scenario) {
  const { start, end, doors, lineupStart: lineup } = clocks;
  let fields: EventIntakePatch = {
    tentative: {
      communitySlug: "club",
      title: "Afterglow Social",
      eventDate: importDate,
      timezone: "UTC",
      ...(start ? { start: local(IMPORTED.start) } : {}),
      ...(end ? { end: local(IMPORTED.end) } : {}),
      ...(doors ? { doors: local(IMPORTED.doors) } : {}),
      ...(lineup ? { lineup: [{
        clientKey: "slot", position: 0, performerLabel: "DJ",
        start: local(IMPORTED.lineupStart), end: local(IMPORTED.lineupEnd),
      }] } : {}),
    },
  };
  if (accepted) fields = accept(fields);
  if (staffStart) fields = { ...fields, eventDate: importDate, timeTba: false, start: local(STAFF_START) };
  for (const step of steps) fields = step === ACCEPT ? accept(fields) : move(fields, step);
  return EventIntakePatchSchema.parse(JSON.parse(JSON.stringify(fields)));
}

type Check = (holds: boolean, invariant: string) => void;

function checkClocks(
  { staffStart, clocks }: Scenario,
  times: ClockTimes,
  date: string,
  check: Check,
  source: string,
) {
  for (const name of names) {
    const at = times[name];
    if (at === undefined) continue;
    const holds = name === "start" && staffStart
      ? at === instant(date, STAFF_START)
      : date === importDate && clocks[name] && at === instant(importDate, IMPORTED[name]);
    check(holds, `${source}, ${name} off the event's date`);
  }
}

function checkPatchedTimes(scenario: Scenario, saved: EventIntakePatch, check: Check) {
  const update = heldUpdatePatch({
    ...saved,
    evidence: ["event.eventDate", "event.start", "event.end", "event.doors", "lineup.0.start"].map(path => evidence(path)),
  }, "discord_announcements");
  const updateDate = update.eventDate ?? importDate;
  const at = (clock: EventIntakePatch["start"]) => clock ? selectEventLocalTime(updateDate, clock, "UTC") : undefined;
  checkClocks(scenario, {
    start: at(update.start),
    end: at(update.end),
    doors: at(update.doors),
    lineupStart: at(update.lineup?.[0]?.start),
    lineupEnd: at(update.lineup?.[0]?.end),
  }, updateDate, check, "heldUpdatePatch");
}

function checkRetainedClocks(scenario: Scenario, out: ClockTimes, dateOnly: boolean, check: Check) {
  for (const name of names) {
    // A date-only event cannot carry an end or doors time.
    const ruledOut = dateOnly && (name === "end" || name === "doors");
    if (scenario.clocks[name] && !ruledOut) check(out[name] !== undefined, `invariant 2, ${name} dropped on its own date`);
  }
}

function checkSchedule(scenario: Scenario, broken: string[]) {
  const label = describeSchedule(scenario);
  const check: Check = (holds, invariant) => {
    if (!holds) broken.push(`${label}: ${invariant}`);
  };
  const saved = savedFields(scenario);
  const promoted = promoteHeldFields(saved, "club");
  const eventDate = promoted.eventDate!;
  const reading = heldImportTimeTba(saved) ? "date_only" : "timed";

  // Accept Date leaves a staffer's saved start on its own date.
  if (saved.start?.dayOffset) {
    check(scenario.moved === "taken back by Accept" && intakeSchedule(promoted).kind === "incomplete", "invariant 3, a start off its date reads as publishable");
    assert.throws(() => normalizeIntakePublication(promoted), /Event start must use the event date/, label);
    return;
  }

  let published: ReturnType<typeof normalizeIntakePublication>;
  try {
    published = normalizeIntakePublication(promoted);
  } catch (error) {
    check(false, `invariant 3, refused: ${(error as Error).message}`);
    return;
  }
  const { schedule, endAt, doorsOpenAt, lineup: slots } = published;
  const out = {
    start: schedule.startAt, end: endAt, doors: doorsOpenAt,
    lineupStart: slots[0]?.startAt, lineupEnd: slots[0]?.endAt,
  };
  checkClocks(scenario, out, eventDate, check, "invariant 1");
  if (eventDate === importDate) checkRetainedClocks(scenario, out, schedule.scheduleKind === "date_only", check);
  check(schedule.scheduleKind === reading && intakeSchedule(promoted).kind === reading, `invariant 3, Open reads ${reading}, row reads ${schedule.scheduleKind}/${intakeSchedule(promoted).kind}`);
  checkPatchedTimes(scenario, saved, check);
}

it("row Publish agrees with Open over every date, clock, and saved start combination", () => {
  const broken: string[] = [];
  let rows = 0;
  for (const scenario of scheduleCases()) {
    checkSchedule(scenario, broken);
    rows++;
  }

  assert.deepEqual(broken, []);
  assert.equal(rows, 2 * (9 * 16 + 8 * 16));
});
