import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Doc } from "../../convex/_generated/dataModel";
import { toPublicProfile } from "../../convex/_profilePublic";
import {
  sanitizeApiProfileUpdateInput,
  previewProfileUpdate,
  submittedEditableFields,
  type ApiProfileUpdateInput,
} from "../../convex/_profileUpdates";
import { claimedPerson } from "./_profileUpdateFixture";

describe("API profile update helpers", () => {
  it("previews edits without changing the stored record or revealing private fields", () => {
    const stored = { ...claimedPerson, bio: "Old bio", fieldVisibility: { bio: "private" as const } };
    const draft = previewProfileUpdate(stored, { displayName: "New name", bio: "New bio" }, "claimed_owner");
    assert.equal(draft.displayName, "New name");
    assert.equal(stored.displayName, "DJ Celine");
    assert.equal(stored.bio, "Old bio");
    assert.equal("bio" in toPublicProfile(draft), false);
    assert.throws(() => previewProfileUpdate(stored, { bio: "Guess" }, "community_submitter"));
  });

  it("normalizes owner-editable profile update fields", () => {
    const result = sanitizeApiProfileUpdateInput(claimedPerson, {
      displayName: "  DJ   Celine  ",
      aliases: ["Celine", "celine"],
      bio: " ",
      person: {
        pronouns: null,
        roleTags: [" DJ ", "dj", "VJ"],
      },
    });

    // displayName and bio are absent from `changedFields`: both normalize to
    // exactly what the profile already holds, and that is the audit record, so
    // it reports what changed rather than what was submitted.
    //
    // They part company in the patch. The display name still normalizes through
    // the validator, because the raw input differs from the stored string even
    // though the normalized form does not. The bio is left out entirely: it is
    // whitespace against a profile that has no bio, so there is nothing to write
    // and the old `bio: undefined` was a clear of a field that was already clear.
    assert.deepEqual(result.changedFields, ["aliases", "person"]);
    assert.deepEqual(result.patch, {
      displayName: "DJ Celine",
      sortName: "dj celine",
      aliases: ["Celine"],
      person: {
        roleTags: ["DJ", "VJ"],
      },
    });
  });

  // Convex redacts plain `Error` messages on production deployments, so every
  // one of these reached the form as "try again once the backend is reachable"
  // for a name the person could simply have lengthened. The structured payload
  // survives, which is how link errors already answered.
  it("rejects invalid input in a shape that survives production", () => {
    const invalid: Array<[string, ApiProfileUpdateInput, string]> = [
      ["display name too short", { displayName: "a" }, "PROFILE_INPUT_INVALID"],
      [
        "too many aliases",
        { aliases: Array.from({ length: 40 }, (_u, i) => `alias-${i}`) },
        "PROFILE_INPUT_INVALID",
      ],
      // The community may not edit a field the profile marks private. No value
      // would be accepted, so this answers as an authority refusal rather than
      // asking the caller to correct something.
      ["field not editable", { headline: "Updated" }, "PROFILE_FIELD_FORBIDDEN"],
      // Caught by shape validation before the permission check: a community
      // field on a person profile is a malformed request, not an authority one.
      ["wrong profile type", { community: { subtype: "Club" } }, "PROFILE_INPUT_INVALID"],
    ];

    for (const [label, input, expectedCode] of invalid) {
      assert.throws(
        () =>
          sanitizeApiProfileUpdateInput(
            {
              ...claimedPerson,
              claimState: "unclaimed",
              // So the "field not editable" case has something to refuse: the
              // community may not edit a field the profile marks private.
              fieldVisibility: { headline: "private" },
            } as Doc<"profiles">,
            input,
            "community_submitter",
          ),
        (error: unknown) => {
          const data = (error as { data?: { code?: string; message?: string } }).data;

          assert.equal(data?.code, expectedCode, label);
          assert.ok((data?.message ?? "").length > 0, label);

          return true;
        },
        label,
      );
    }
  });

  it("requires claimed-owner edit permission and compatible type fields", () => {
    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(
          { ...claimedPerson, claimState: "unclaimed" } as Doc<"profiles">,
          { headline: "Updated" },
        ),
      /Only a claimed profile owner can update the headline field/,
    );

    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(claimedPerson, {
          community: {
            subtype: "Club",
          },
        }),
      /Community fields cannot be updated for a person profile/,
    );
  });

  it("reports nothing changed when a save re-sends what is already stored", () => {
    // The editor posts every field group it rendered on every save, so without
    // the diff a typo fix records "aliases, tags, links, roles updated" and a
    // no-op save records a broad update anyway. That history is what a claiming
    // owner inherits.
    const result = sanitizeApiProfileUpdateInput(claimedPerson, {
      displayName: "DJ Celine",
      aliases: [],
      tags: [],
      person: { roleTags: ["DJ"] },
    });

    assert.deepEqual(result.changedFields, []);
  });

  it("keeps an empty nested group out of the permission preflight", () => {
    // The preflight decides which fields the permission check sees. Counting an
    // empty group made the refusal depend on whether that group happened to be
    // withheld -- a withheld one answered with the field-specific message, an
    // editable one fell through to the generic empty-request error -- which is
    // the response oracle this preflight exists to close. Both asked for
    // nothing, so both have to answer the same.
    assert.deepEqual(
      submittedEditableFields({ person: {} } as ApiProfileUpdateInput),
      [],
    );
    assert.deepEqual(
      submittedEditableFields({ community: {} } as ApiProfileUpdateInput),
      [],
    );

    // A group that names one of its own fields still counts, whatever the value.
    assert.deepEqual(
      submittedEditableFields({ person: { roleTags: [] } } as ApiProfileUpdateInput),
      ["person"],
    );
  });

  it("rejects a nested group that names no field", () => {
    // `{ person: {} }` asked for nothing, but recording the group as submitted
    // satisfied the at-least-one-field check and returned success. An empty
    // nested object is the same empty write the top-level check already refuses.
    assert.throws(
      () =>
        sanitizeApiProfileUpdateInput(
          claimedPerson as unknown as Doc<"profiles">,
          { person: {} } as ApiProfileUpdateInput,
          "claimed_owner",
        ),
      /At least one editable profile field is required/,
    );
  });

  it("lets the community correct an unclaimed profile, and stops at a claimed one", () => {
    const unclaimedPerson = { ...claimedPerson, claimState: "unclaimed" } as Doc<"profiles">;
    const edit = { displayName: "Snek", person: { roleTags: ["DJ"] } };

    // `person` is absent: the fixture already carries roleTags ["DJ"], so only
    // the display name actually changed.
    assert.deepEqual(
      sanitizeApiProfileUpdateInput(unclaimedPerson, edit, "community_submitter").changedFields,
      ["displayName"],
    );
    assert.throws(
      () => sanitizeApiProfileUpdateInput(claimedPerson, edit, "community_submitter"),
      /cannot be edited on a profile you do not own/,
    );
  });
});
