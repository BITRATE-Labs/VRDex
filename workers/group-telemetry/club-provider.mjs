import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { VrchatProviderError } from "./vrchat-client.mjs";
import {
  enc,
  fail,
  matches,
  id,
  object,
  text,
  keys,
  ids,
  instant,
  providerInstant,
  calendarWindow,
  location,
} from "./club-validation.mjs";
import { planOperation } from "./club-operation-plan.mjs";

// Source contract refreshed 2026-09-14: https://vrchat.community/reference/
// get-group, get-group-members, search-group-members, get-group-member,
// get-group-requests, get-group-invites, get-group-roles, get-group-bans,
// get-group-posts, get-group-audit-logs, respond-group-join-request,
// create-group-invite, delete-group-invite, add-group-member-role,
// remove-group-member-role, kick-group-member, ban-group-member,
// unban-group-member, add-group-post, update-group-post, delete-group-post,
// create-instance, close-instance, get-friend-status, invite-user,
// get-group-calendar-events, create-group-calendar-event,
// update-group-calendar-event, delete-group-calendar-event, upload-image.
// This is a provider transport boundary, NOT the human authorization boundary.
// Callers must claim an authorized operation before execute. Nothing here retries.
const MAX_BYTES = 2 * 1024 * 1024;
const ARTWORK_MAX_BYTES = 10 * 1024 * 1024;
const CALENDAR_ITEMS = 200;
// Convex refuses a result over 500,000 JSON bytes; escaping can inflate
// a 2000-character description, so count the serialized size too.
const CALENDAR_RESULT_BYTES = 490_000;

const NON_PUBLIC = new BlockList();
for (const range of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::1/128",
  "::/128",
  "fc00::/7",
  "fe80::/10",
]) {
  const [network, prefix] = range.split("/");
  NON_PUBLIC.addSubnet(network, Number(prefix), isIP(network) === 6 ? "ipv6" : "ipv4");
}
// The poster URL is organiser input fetched from a credentialed backend. BlockList also matches IPv4-mapped IPv6.
// ponytail: this check and fetch's connect resolve separately, so DNS rebinding remains; pin the address if global fetch gains a lookup hook.
async function requirePublicHost(hostname, lookup) {
  const host = hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (
    !addresses.length ||
    addresses.some(({ address }) => NON_PUBLIC.check(address, isIP(address) === 6 ? "ipv6" : "ipv4"))
  )
    fail("artwork");
}

async function readArtworkBytes(reader, maxBytes, contentType) {
  const chunks = [];
  let length = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    length += chunk.value.length;
    if (length > maxBytes) fail("artwork");
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, contentType };
}

/** Fetch poster artwork for upload. Throws on anything but a bounded https PNG from a public address. */
export async function fetchArtwork(
  url,
  { fetcher = fetch, timeoutMs = 15_000, maxBytes = ARTWORK_MAX_BYTES, lookup = dnsLookup } = {},
) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:") fail("artwork");
  await requirePublicHost(hostname, lookup);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(url, { redirect: "error", signal: controller.signal });
    const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const reader = response.body?.getReader();
    try {
      if (
        !response.ok ||
        !reader ||
        contentType !== "image/png" ||
        Number(response.headers.get("content-length")) > maxBytes
      )
        fail("artwork");
      return await readArtworkBytes(reader, maxBytes, contentType);
    } finally {
      await reader?.cancel().catch(() => {});
    }
  } finally {
    clearTimeout(timer);
  }
}

function pageOptions(options) {
  const n = options.n ?? 50,
    offset = options.offset ?? 0;
  if (!Number.isSafeInteger(n) || n < 1 || n > 100 || !Number.isSafeInteger(offset) || offset < 0)
    fail();
  return { n, offset };
}

function outcome(error, submitted) {
  const status = Number.isInteger(error?.status) ? error.status : 0;
  const definite = status >= 400 && status < 500 && status !== 408;
  return {
    status: submitted && !definite ? "indeterminate" : "rejected",
    code: error instanceof VrchatProviderError ? error.category : "provider_error",
    ...(status ? { httpStatus: status } : {}),
    ...(Number.isFinite(error?.retryAfterMs) ? { retryAfterMs: error.retryAfterMs } : {}),
  };
}

function appendCalendarPage(provider, rows, window) {
  const { found, start, end } = window;
  for (const row of rows) {
    const item = provider.calendarItem(row);
    if (
      !item ||
      found.has(item.id) ||
      Date.parse(item.startsAt) < start ||
      Date.parse(item.startsAt) >= end
    )
      continue;
    window.size += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (found.size === CALENDAR_ITEMS || window.size > CALENDAR_RESULT_BYTES) return false;
    found.set(item.id, item);
  }
  return true;
}

function calendarPage(raw) {
  const rows = Array.isArray(raw) ? raw : object(raw).results;
  if (!Array.isArray(rows) || rows.length > 100) fail("schema_drift");
  const hasNext = Array.isArray(raw) ? rows.length === 100 : raw.hasNext;
  if (typeof hasNext !== "boolean" || (hasNext && rows.length === 0)) fail("schema_drift");
  return { rows, hasNext };
}

function validatedMember(provider, group, user) {
  const member = group.myMember;
  if (member != null) {
    provider.scoped(member);
    if (
      member.userId !== user.id ||
      !Array.isArray(member.permissions) ||
      member.permissions.some((permission) => typeof permission !== "string" || permission.length > 100)
    )
      fail("schema_drift");
  }
  return member;
}

function authoritySnapshot(provider, group, user) {
  const member = validatedMember(provider, group, user);
  const roleIds = member?.roleIds ?? [];
  const roles = group.roles ?? [];
  if (!Array.isArray(roles) || roles.length > 100) fail("schema_drift");
  roles.forEach((role) => {
    provider.scoped(role);
    id(role.id, "grol");
  });
  return {
    groupId: provider.groupId,
    userId: user.id,
    ownerUserId: id(group.ownerId, "usr"),
    membershipStatus: member?.membershipStatus ?? group.membershipStatus ?? "inactive",
    permissions: member ? [...new Set(member.permissions)] : [],
    observedAt: provider.clock(),
    has2FA: member?.has2FA === true,
    roleIds: ids(roleIds, "grol"),
    roles,
    group: {
      name: group.name,
      privacy: group.privacy,
      joinState: group.joinState,
      memberCount: group.memberCount,
    },
  };
}

async function instancePage(provider, n, offset) {
  // This endpoint has no pagination. Bound the response and slice locally.
  const response = object(
    await provider.request(
      `/users/${enc(provider.expectedUserId)}/instances/groups/${enc(provider.groupId)}`,
    ),
  );
  if (!Array.isArray(response.instances) || response.instances.length > 1000) fail("schema_drift");
  const observedAt = Date.parse(providerInstant(response.fetchedAt));
  const rows = response.instances.filter((row) => {
    provider.scoped(row);
    object(row.world);
    if (row.ownerId !== provider.groupId || row.type !== "group" || typeof row.active !== "boolean")
      fail("destination_scope");
    if (row.location !== location(provider.groupId, row.world.id, row.instanceId))
      fail("destination_scope");
    const closedAt = row.closedAt == null ? null : Date.parse(providerInstant(row.closedAt));
    return row.active && (closedAt === null || closedAt > observedAt);
  });
  return {
    items: rows.slice(offset, offset + n),
    nextOffset: offset + n < rows.length ? offset + n : null,
    observedAt,
  };
}

function groupPagePath(provider, kind, options, n, offset, audit) {
  const paths = {
    members: "members",
    search: "members/search",
    requests: "requests",
    invites: "invites",
    roles: "roles",
    bans: "bans",
    posts: "posts",
    audit: "auditLogs",
    audit_recovery: "auditLogs",
  };
  if (!Object.hasOwn(paths, kind)) fail();
  const params = new URLSearchParams({ n: String(n), offset: String(offset) });
  if (kind === "search") params.set("query", text(options.search?.trim(), 100, 3));
  if (audit) {
    for (const key of ["startDate", "endDate"])
      if (options[key] !== undefined) params.set(key, instant(options[key]));
    if (
      options.startDate &&
      options.endDate &&
      Date.parse(options.startDate) > Date.parse(options.endDate)
    )
      fail();
  }
  // Roles has no provider pagination. Fetch once, bound, then slice locally.
  return `${provider.base}/${paths[kind]}${kind === "roles" ? "" : `?${params}`}`;
}

function groupPage(provider, raw, kind, n, offset, audit) {
  const rows = kind === "posts" ? object(raw).posts : audit ? object(raw).results : raw;
  if (!Array.isArray(rows) || rows.length > (kind === "roles" ? 100 : n)) fail("schema_drift");
  rows.forEach((row) => {
    // Recovery must count malformed entries; object rows still require exact group scope.
    if (kind === "audit_recovery" && (!row || typeof row !== "object" || Array.isArray(row))) return;
    provider.scoped(row);
  });
  const items = kind === "roles" ? rows.slice(offset, offset + n) : rows;
  const hasNext =
    kind === "roles"
      ? offset + n < rows.length
      : audit
        ? raw.hasNext
        : kind === "posts"
          ? offset + items.length < raw.total
          : items.length === n;
  if (typeof hasNext !== "boolean" || (hasNext && items.length === 0)) fail("schema_drift");
  return { items, nextOffset: hasNext ? offset + items.length : null, observedAt: provider.clock() };
}

function authorizedPlan(provider, operation, plan, authority) {
  if (authority.membershipStatus !== "member") fail("membership");
  if (
    plan.permissions.some(
      (permission) =>
        !authority.permissions.includes("*") && !authority.permissions.includes(permission),
    )
  )
    fail("provider_permissions");
  const changesProtectedMember = [
    "assign_role",
    "remove_role",
    "remove_member",
    "ban_member",
    "unban_member",
  ].includes(operation.kind);
  if (
    changesProtectedMember &&
    [provider.expectedUserId, authority.ownerUserId].includes(operation.targetUserId)
  )
    fail("protected_target");
  const currentRoleIds = plan.roleIds.map((roleId) => {
    const role = authority.roles.find(
      (candidate) => candidate.id.toLowerCase() === roleId.toLowerCase(),
    );
    if (!role) fail("role_scope");
    return role.id;
  });
  if (currentRoleIds.some((id, index) => id !== plan.roleIds[index])) {
    if (operation.kind === "assign_role" || operation.kind === "remove_role")
      plan = provider.plan({ ...operation, roleId: currentRoleIds[0] });
    else plan = provider.plan({ ...operation, roleIds: currentRoleIds });
  }
  if (
    operation.kind === "create_instance" &&
    operation.access === "public" &&
    authority.group.privacy !== "default"
  )
    fail("group_visibility");
  return plan;
}

async function checkPostVersion(provider, operation) {
  const page = await provider.readPage("posts", { n: 20, offset: operation.postPageOffset });
  const post = page.items.find((item) => item.id === operation.postId);
  if (!post || post.updatedAt !== operation.expectedUpdatedAt) fail("post_changed");
}

async function uploadArtwork(provider, plan, artwork) {
  const form = new FormData();
  form.set("file", new Blob([artwork], { type: "image/png" }), "artwork.png");
  form.set("tag", "gallery");
  // A refused or malformed upload rejects the operation; the event write is not sent.
  const file = object(await provider.request("/file/image", { method: "POST", form }));
  if (!matches(file.id, "file")) fail("schema_drift");
  plan.body.imageId = file.id;
}

export class ClubProvider {
  constructor({ client, groupId, expectedUserId, clock = Date.now, fetchImage = fetchArtwork }) {
    if (!client || typeof client.request !== "function") fail();
    this.client = client;
    this.groupId = id(groupId, "grp");
    this.expectedUserId = id(expectedUserId, "usr");
    this.clock = clock;
    this.fetchImage = fetchImage;
    this.base = `/groups/${enc(this.groupId)}`;
    this.calendarBase = `/calendar/${enc(this.groupId)}`;
  }

  // ponytail: PNG only, no conversion in a dependency-free worker; add a PNG rendition route on the web app if posters are mostly JPEG or WebP
  async artwork(url) {
    try {
      if (new URL(url).protocol !== "https:") return undefined;
      const { bytes, contentType } = await this.fetchImage(url);
      return contentType === "image/png" &&
        bytes instanceof Uint8Array &&
        bytes.length > 0 &&
        bytes.length <= ARTWORK_MAX_BYTES
        ? bytes
        : undefined;
    } catch {
      return undefined;
    }
  }

  calendarItem(row) {
    object(row);
    if (row.ownerId !== undefined && row.ownerId !== this.groupId) fail("provider_scope");
    if (row.deletedAt != null) return null;
    const description = row.description ?? "";
    if (!matches(row.id, "cal") || typeof row.title !== "string" || typeof description !== "string")
      fail("schema_drift");
    const startsAt = providerInstant(row.startsAt);
    const updatedAt = [row.updatedAt, row.createdAt].find(
      (value) => typeof value === "string" && Number.isFinite(Date.parse(value)),
    );
    return {
      id: row.id,
      title: row.title,
      description: description.slice(0, 2000),
      startsAt,
      endsAt: providerInstant(row.endsAt),
      updatedAt: updatedAt ? providerInstant(updatedAt) : startsAt,
    };
  }

  /** Group calendar items starting in [from, to), read month by month. */
  async listCalendar(window) {
    const { from, to } = calendarWindow(window);
    const start = Date.parse(from),
      end = Date.parse(to);
    const found = new Map();
    const result = { found, start, end, size: 0 };
    const first = new Date(start);
    for (
      let month = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1);
      month < end;
      month = Date.UTC(new Date(month).getUTCFullYear(), new Date(month).getUTCMonth() + 1, 1)
    ) {
      for (let offset = 0, hasNext = true; hasNext; ) {
        const params = new URLSearchParams({
          date: new Date(month).toISOString(),
          n: "100",
          offset: String(offset),
        });
        const raw = await this.request(`${this.calendarBase}?${params}`);
        const page = calendarPage(raw);
        hasNext = page.hasNext;
        const { rows } = page;
        if (!appendCalendarPage(this, rows, result))
          return { calendarEvents: [...found.values()], calendarEventsTruncated: true };
        offset += rows.length;
      }
    }
    return { calendarEvents: [...found.values()], calendarEventsTruncated: false };
  }

  request(path, options = {}) {
    return this.client.request(path, { ...options, maxResponseBytes: MAX_BYTES });
  }

  scoped(record) {
    object(record);
    if (record.groupId !== undefined && record.groupId !== this.groupId) fail("provider_scope");
    return record;
  }

  async readAuthority({ shouldStop = () => false } = {}) {
    if (shouldStop()) return null;
    const user = object(await this.request("/auth/user"));
    if (user.id !== this.expectedUserId) fail("authentication");
    if (shouldStop()) return null;
    const group = object(await this.request(`${this.base}?includeRoles=true`));
    if (group.id !== this.groupId) fail("provider_scope");
    return authoritySnapshot(this, group, user);
  }

  async readPage(kind, options = {}) {
    const audit = kind === "audit" || kind === "audit_recovery";
    keys(options, [
      "n",
      "offset",
      ...(kind === "search" ? ["search"] : []),
      ...(audit ? ["startDate", "endDate"] : []),
    ]);
    const { n, offset } = pageOptions(options);
    if (kind === "instances") return instancePage(this, n, offset);
    const path = groupPagePath(this, kind, options, n, offset, audit);
    const raw = await this.request(path);
    return groupPage(this, raw, kind, n, offset, audit);
  }

  async getMember(userId) {
    id(userId, "usr");
    const member = this.scoped(await this.request(`${this.base}/members/${enc(userId)}`));
    if (member.userId !== userId) fail("provider_scope");
    return member;
  }

  validateDestination(record, worldId, instanceId) {
    object(record);
    location(this.groupId, worldId, instanceId);
    if (
      record.worldId !== worldId ||
      record.instanceId !== instanceId ||
      record.ownerId !== this.groupId ||
      record.type !== "group"
    )
      fail("destination_scope");
    return record;
  }

  async readDestination({ worldId, instanceId }) {
    location(this.groupId, worldId, instanceId);
    return this.validateDestination(
      await this.request(`/instances/${enc(worldId)}:${enc(instanceId)}`),
      worldId,
      instanceId,
    );
  }

  async getInstanceInviteEligibility({ targetUserId, worldId, instanceId }) {
    id(targetUserId, "usr");
    const destination = await this.readDestination({ worldId, instanceId });
    const status = object(await this.request(`/user/${enc(targetUserId)}/friendStatus`));
    if (typeof status.isFriend !== "boolean") fail("schema_drift");
    const open =
      destination.active === true &&
      (destination.closedAt == null ||
        (Number.isFinite(Date.parse(destination.closedAt)) &&
          Date.parse(destination.closedAt) > this.clock()));
    // This checks an accessible, running group destination, not whether the recipient
    // can enter it. An invite cannot override age, membership, role or ban checks.
    return {
      friendship: status.isFriend ? "friend" : "not_friend",
      destinationOpen: open,
      eligible: status.isFriend && open,
      observedAt: this.clock(),
    };
  }

  async getFriendship(targetUserId) {
    id(targetUserId, "usr");
    const status = object(await this.request(`/user/${enc(targetUserId)}/friendStatus`));
    if (typeof status.isFriend !== "boolean") fail("schema_drift");
    return status.isFriend ? "friend" : "not_friend";
  }

  async execute(operation, { onPreflight } = {}) {
    let submitted = false;
    try {
      let plan = this.plan(operation);
      // Before the authority read, so a slow image host cannot age its evidence.
      const artwork = plan.imageUrl === undefined ? undefined : await this.artwork(plan.imageUrl);
      const authority = await this.readAuthority();
      plan = authorizedPlan(this, operation, plan, authority);
      if (operation.kind === "close_instance") await this.readDestination(operation);
      if (operation.kind === "edit_post" || operation.kind === "delete_post") {
        await checkPostVersion(this, operation);
      }
      let friendship, eligibilityObservedAt;
      if (operation.kind === "invite_to_instance") {
        const eligibility = await this.getInstanceInviteEligibility(operation);
        friendship = eligibility.friendship;
        eligibilityObservedAt = eligibility.observedAt;
        if (!eligibility.eligible)
          fail(eligibility.friendship === "not_friend" ? "friendship" : "destination_closed");
      }
      if (onPreflight) await onPreflight({ authority, friendship, eligibilityObservedAt });
      // A read has no side effect, so its failures stay definite.
      if (operation.kind === "list_calendar_events")
        return { status: "succeeded", result: await this.listCalendar(operation) };
      if (artwork) await uploadArtwork(this, plan, artwork);
      submitted = true;
      const result = await this.request(plan.path, {
        method: plan.method,
        allowEmptyResponse: plan.allowEmptyResponse,
        ...(plan.body === undefined ? {} : { body: plan.body }),
      });
      plan.validate(result);
      return { status: "succeeded", result, ...(artwork ? { artworkUploaded: true } : {}) };
    } catch (error) {
      return outcome(error, submitted);
    }
  }

  plan(op) {
    return planOperation(this, op);
  }
}
