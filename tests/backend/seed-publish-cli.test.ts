import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fitCarriedProfiles,
  misplacedMigrationFlag,
  misplacedPublishFlag,
  readOption,
  unknownOption,
  VALUE_OPTIONS,
} from "../../scripts/publish-seed-batch.mjs";

describe("seed publish CLI option parsing", () => {
  it("treats a missing or flag-shaped value as absent", () => {
    assert.equal(readOption(["--reason", "Source permits it."], "--reason"), "Source permits it.");
    assert.equal(readOption(["--reason", "--accept-fields", "--apply"], "--reason"), undefined);
    assert.equal(readOption(["--apply", "--reason"], "--reason"), undefined);
    assert.equal(readOption(["--apply"], "--reason"), undefined);
  });

  // Without `--set-visibility` the run is a bulk publication, so
  // `--rederive-values --apply` -- meant to replay values onto profiles that are
  // already live -- would publish every pending candidate in the batch instead.
  // A typo that changes which operation runs is not a typo to absorb.
  it("refuses migration-only flags outside visibility mode", () => {
    assert.equal(
      misplacedMigrationFlag(undefined, { "--rederive-values": true, "--field-keys": false }),
      "--rederive-values",
    );
    assert.equal(
      misplacedMigrationFlag(undefined, { "--rederive-values": false, "--field-keys": true }),
      "--field-keys",
    );

    // `--field-keys` with no value still means the operator asked for it.
    // Reading that as absent let the misplaced form through to a bulk
    // publication, which is the operation this guard exists to keep separate.
    assert.equal(
      misplacedMigrationFlag(undefined, { "--rederive-values": false, "--field-keys": true }),
      "--field-keys",
    );

    // Every value-taking option is refused when its value is missing, because
    // `readOption` cannot tell that from the option being absent and the two mean
    // opposite things. `--set-visibility --apply` read as "no visibility mode"
    // runs a bulk publication instead of a migration.
    for (const name of VALUE_OPTIONS) {
      assert.equal(readOption([name, "--apply"], name), undefined, name);
      assert.equal(readOption([name], name), undefined, name);
    }

    assert.ok(VALUE_OPTIONS.includes("--set-visibility"));
    assert.ok(VALUE_OPTIONS.includes("--field-keys"));

    // In visibility mode both belong, and neither is required.
    assert.equal(
      misplacedMigrationFlag("public", { "--rederive-values": true, "--field-keys": true }),
      undefined,
    );
    assert.equal(
      misplacedMigrationFlag(undefined, { "--rederive-values": false, "--field-keys": false }),
      undefined,
    );
  });
});

describe("seed publish option safety", () => {
  it("refuses a misspelled option instead of running a different operation", () => {
    // The two reported spellings, both of which changed what the run did.
    // `--set-visibilty` leaves the real selector unset, so the run falls past
    // the migration into a bulk publication.
    assert.deepEqual(
      unknownOption(["--batch-id", "b", "--set-visibilty", "public", "--apply"]),
      { name: "--set-visibilty", reason: "unknown" },
    );

    // `--field-key` leaves `--field-keys` absent, which the script reads as
    // every accepted field, so a migration scoped to one key exposes all.
    assert.deepEqual(
      unknownOption(["--set-visibility", "public", "--field-key", "aliases"]),
      { name: "--field-key", reason: "unknown" },
    );
  });

  it("refuses an option that lost its dashes", () => {
    // The dashes are what made the earlier fix work at all: it filtered to
    // `--` tokens, so a `--field-keys` typed without them left both tokens
    // unclaimed and `fieldKeys` undefined, which this script reads as every
    // accepted field.
    assert.deepEqual(
      unknownOption(["--set-visibility", "public", "field-keys", "aliases", "--apply"]),
      { name: "field-keys", reason: "positional" },
    );

    // One dash short counts too.
    assert.deepEqual(
      unknownOption(["--set-visibility", "public", "-field-keys", "aliases"]),
      { name: "-field-keys", reason: "positional" },
    );
  });

  it("does not mistake an option value for a stray argument", () => {
    // Walking positionally means knowing which options consume the token after
    // them, or every value would read as unclaimed.
    assert.equal(
      unknownOption(["--reason", "Source permits listing these publicly.", "--apply"]),
      undefined,
    );

    // A value option whose value is missing consumes nothing, so the flag after
    // it is still checked rather than swallowed as its argument.
    assert.deepEqual(
      unknownOption(["--reason", "--apply", "--apply"]),
      { name: "--apply", reason: "repeated" },
    );
  });

  describe("carried simulation state", () => {
    // The shape the real batch carries: a Convex id and the two field keys the
    // NWinn import actually holds.
    const entry = (index: number) => ({
      profileId: `m57${String(index).padStart(29, "0")}`,
      fieldVisibility: { outboundLinks: "public", personRoleTags: "public" },
    });
    const entries = (count: number) =>
      Array.from({ length: count }, (_unused, index) => entry(index));
    const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

    it("passes a payload that already fits through untouched", () => {
      const carried = entries(10);
      const result = fitCarriedProfiles(carried, 20_000);

      assert.deepEqual(result.carried, carried);
      assert.equal(result.complete, true);
    });

    it("sheds the detail before the membership", () => {
      // 405 profiles at roughly 119 bytes each is about 48KB, over the budget and
      // over the Windows command line that budget exists for. The run that found
      // this died at 244 profiles with no error to inspect, because the spawn
      // never happened.
      const result = fitCarriedProfiles(entries(405), 20_000);

      // Every profile still counted, which is what keeps the totals right.
      assert.equal(result.carried.length, 405);
      assert.ok(bytes(result.carried) <= 20_000);
      // Detail gone, and said so.
      assert.deepEqual(Object.keys(result.carried[0] ?? {}), ["profileId"]);
      assert.equal(result.complete, false);
    });

    it("drops entries only when the identifiers alone will not fit", () => {
      const result = fitCarriedProfiles(entries(4_000), 20_000);

      assert.ok(result.carried.length > 0);
      assert.ok(result.carried.length < 4_000);
      assert.ok(bytes(result.carried) <= 20_000);
      assert.equal(result.complete, false);
    });

    it("keeps an empty carry empty and complete", () => {
      assert.deepEqual(fitCarriedProfiles([], 20_000), { carried: [], complete: true });
    });
  });

  it("refuses publication-only flags inside the visibility migration", () => {
    // `--accept-fields` patches unreviewed fields to accepted on the way
    // through publication. The migration has no such step and selects only
    // fields already accepted, so the flag was recognized, dropped, and the run
    // reported success having done none of what it promised.
    assert.equal(
      misplacedPublishFlag("public", { "--accept-fields": true }),
      "--accept-fields",
    );

    // Still fine where it belongs.
    assert.equal(
      misplacedPublishFlag(undefined, { "--accept-fields": true }),
      undefined,
    );
  });

  it("accepts the equals form of the target selector", () => {
    // `resolveTargetName` reads `--target=prod`, so refusing it here would
    // reject a run the rest of the script is happy with.
    assert.equal(
      unknownOption(["--batch-id", "b", "--target=prod", "--apply"]),
      undefined,
    );

    // Still one option, so giving it twice in either spelling is still a repeat.
    assert.deepEqual(
      unknownOption(["--target", "prod", "--target=dev"]),
      { name: "--target=dev", reason: "repeated" },
    );

    // Only `--target`. Every other option is read by an exact match, so the
    // equals form would reach the run as absent -- which for `--reason` means a
    // migration with no recorded decision.
    assert.deepEqual(
      unknownOption(["--reason=because"]),
      { name: "--reason=because", reason: "unknown" },
    );
  });

  it("refuses a repeated option rather than silently taking the first", () => {
    assert.deepEqual(
      unknownOption(["--set-visibility", "public", "--set-visibility", "private"]),
      { name: "--set-visibility", reason: "repeated" },
    );
  });

  it("accepts a well-formed run, separator and all", () => {
    assert.equal(
      unknownOption([
        "--",
        "--batch-id",
        "seed_fake_2026_001",
        "--set-visibility",
        "public",
        "--field-keys",
        "aliases",
        "--rederive-values",
        "--apply",
        "--target",
        "prod",
      ]),
      undefined,
    );
  });
});
