import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  convexTargetEnv,
  resolveTargetName,
  SEED_SCRIPT_TARGET_HELP,
  targetSelectorFlagError,
} from "../convex-target.ts";

export function fail(message) {
  console.error(message);
  process.exit(1);
}

// Resolve and announce the target only when an operator runs the command.
export function requireOperatorTarget(args) {
  const legacy = targetSelectorFlagError(args, SEED_SCRIPT_TARGET_HELP);

  if (legacy) {
    fail(legacy);
  }

  const requested = resolveTargetName(args);
  const target = requested.error ? { ok: false, error: requested.error } : convexTargetEnv(requested.name);
  if (!target.ok) fail(target.error);

  console.error(`→ convex ${target.label} (${target.deployment})`);
  return target;
}

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function isSeedEntry(moduleUrl) {
  const entryPath = process.argv[1] ? path.resolve(process.argv[1]) : undefined;
  return entryPath?.toLowerCase() === fileURLToPath(moduleUrl).toLowerCase();
}
