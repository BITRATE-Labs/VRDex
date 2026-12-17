import { spawnSync } from "node:child_process";

import { convexCliPath } from "../convex-target.ts";
import { fail, repoRoot, requireOperatorTarget } from "./seed-operator.mjs";
import { readOption, unknownOption } from "../publish-seed-batch.mjs";

const profileOptions = [
  "--reason",
  "--actor-token",
  "--actor-issuer",
  "--actor-subject",
  "--actor-name",
  "--target",
];

// Reuse the seed parser's handling of package-manager separators, repeats and --target=.
export function parseProfileOptions(args, usage, { values = [], flags = [] } = {}) {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(usage);
    return null;
  }

  const valueOptions = ["--slug", ...values, ...profileOptions];
  const knownOptions = [...valueOptions, ...flags, "--confirm-claimed", "--apply"];
  const option = (name) => readOption(args, name);
  const unknown = unknownOption(args, knownOptions, valueOptions);

  if (unknown !== undefined) {
    fail(
      `${unknown.reason === "repeated" ? "Repeated" : "Unrecognized"} option "${unknown.name}".\n\n${usage}`,
    );
  }

  for (const name of valueOptions) {
    if (args.includes(name) && option(name) === undefined) {
      fail(`${name} needs a value.\n\n${usage}`);
    }
  }

  const slug = option("--slug");

  if (!slug) {
    fail(`--slug is required.\n\n${usage}`);
  }
  return {
    option,
    slug,
    dryRun: !args.includes("--apply"),
    confirmClaimed: args.includes("--confirm-claimed"),
  };
}

export function requireProfileActor(option, usage) {
  const actorToken = option("--actor-token");
  const actorIssuer = option("--actor-issuer");
  const actorSubject = option("--actor-subject");
  const actorName = option("--actor-name");
  if (!actorToken || !actorIssuer || !actorSubject) {
    fail(`This run requires actor identity.\n\n${usage}`);
  }
  return {
    tokenIdentifier: actorToken,
    issuer: actorIssuer,
    subject: actorSubject,
    ...(actorName ? { displayName: actorName } : {}),
  };
}

export function runProfileOperation(args, label, operation, payload) {
  const target = requireOperatorTarget(args);
  const result = spawnSync(process.execPath, [convexCliPath, "run", operation, JSON.stringify(payload)], {
    cwd: repoRoot,
    encoding: "utf8",
    env: target.env,
    windowsHide: true,
  });

  if (result.status !== 0) {
    fail(`${label} call failed.\n${result.stderr ?? ""}`);
  }

  try {
    return JSON.parse(result.stdout.trim());
  } catch {
    fail(`The ${label.toLowerCase()} call succeeded but its output could not be parsed.`);
  }
}
