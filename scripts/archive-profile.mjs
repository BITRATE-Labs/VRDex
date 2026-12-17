import { CONVEX_TARGET_NAMES } from "./convex-target.ts";
import { fail } from "./lib/seed-operator.mjs";
import {
  parseProfileOptions,
  requireProfileActor,
  runProfileOperation,
} from "./lib/profile-operator.mjs";

const args = process.argv.slice(2);

const USAGE = [
  "Usage: pnpm ops:profile-archive -- --slug <profile-slug> \\",
  "  --actor-token <id> --actor-issuer <issuer> --actor-subject <subject> [--actor-name <name>] \\",
  "  --reason <why this row should not be on the site> \\",
  "  [--unarchive] [--confirm-claimed] [--apply] \\",
  `  [--target <${CONVEX_TARGET_NAMES.join("|")}>]`,
  "",
  "Without --apply this prints what would change and writes nothing.",
  "",
  "Archival hides a profile from every public surface and releases the search",
  "terms it contributed. It is reversible with --unarchive, and it never deletes:",
  "the row, its slug and its audit trail all survive, because releasing the slug",
  "would let a later import take the name and rebuild the identity elsewhere.",
  "",
  "This is not suppression. Suppression records that somebody asked to be hidden",
  "and is resolved by a reviewer; archival is the operator saying a row should",
  "not exist -- a name that is a pasted URL, a placeholder that is not a person.",
  "Filing the wrong one puts a fabricated take-down in the moderation history.",
  "",
  "--confirm-claimed is required to archive a claimed profile, which takes a page",
  "away from the person answerable for it.",
].join("\n");

function main() {
  const parsed = parseProfileOptions(args, USAGE, { flags: ["--unarchive"] });
  if (!parsed) return;
  const { option, slug, dryRun, confirmClaimed } = parsed;
  const reason = option("--reason");
  if (!reason) {
    fail(`--reason is required, recording why this profile is coming off the site.\n\n${USAGE}`);
  }
  const actor = requireProfileActor(option, USAGE);
  const archived = !args.includes("--unarchive");
  const response = runProfileOperation(args, "Archival", "profileArchival:setProfileArchivedAsOperator", {
    slug,
    archived,
    reason,
    dryRun,
    confirmClaimed,
    actor,
  });
  const verb = archived ? "Archive" : "Restore";

  if (response.changed === false) {
    console.log(
      `\n${response.displayName} (${response.slug}) is already ${response.publicSurfacingState}. Nothing to do.`,
    );
    return;
  }

  console.log(
    `\n${dryRun ? `Would ${verb.toLowerCase()}` : `${verb}d`} ${response.displayName} (${response.slug}): ` +
      `now ${response.publicSurfacingState}.`,
  );

  if (dryRun) {
    console.log("\nDry run. Nothing was written. Re-run with --apply to write.");
  }
}

main();
