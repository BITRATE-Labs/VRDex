import { VrchatProviderError } from "./vrchat-client.mjs";

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
export const enc = encodeURIComponent;

export function fail(code = "invalid_input") {
  throw new VrchatProviderError(code, { category: code });
}
export function matches(value, prefix) {
  return typeof value === "string" && new RegExp(`^${prefix}_${UUID}$`).test(value);
}
export function id(value, prefix) {
  if (!matches(value, prefix)) fail();
  return value;
}
export function object(value, code = "schema_drift") {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code);
  return value;
}
export function text(value, max, min = 1) {
  if (
    typeof value !== "string" ||
    value.length < min ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  )
    fail();
  return value;
}
export function bool(value) {
  if (typeof value !== "boolean") fail();
  return value;
}
export function choice(value, choices) {
  if (!choices.includes(value)) fail();
  return value;
}
export function keys(value, allowed) {
  object(value, "invalid_input");
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail();
}
export function ids(value, prefix) {
  if (!Array.isArray(value) || value.length > 100 || new Set(value).size !== value.length) fail();
  return value.map((item) => id(item, prefix));
}
export function instant(value) {
  text(value, 40);
  if (!Number.isFinite(Date.parse(value))) fail();
  return new Date(value).toISOString();
}
export function providerInstant(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) fail("schema_drift");
  return new Date(value).toISOString();
}
// The Convex payload rule: a non-empty window of at most 92 days.
export function calendarWindow(value) {
  keys(value, ["kind", "from", "to"]);
  const from = instant(value.from),
    to = instant(value.to);
  const span = Date.parse(to) - Date.parse(from);
  if (span <= 0 || span > 92 * 86_400_000) fail();
  return { from, to };
}

export function location(groupId, worldId, instanceId) {
  id(worldId, "wrld");
  text(instanceId, 500);
  if (/[\s:/?#\\%]/.test(instanceId)) fail();
  const groups = [...instanceId.matchAll(/~group\(([^)]+)\)/g)].map((match) => match[1]);
  if (groups.length !== 1 || groups[0] !== groupId) fail("destination_scope");
  return `${worldId}:${instanceId}`;
}
