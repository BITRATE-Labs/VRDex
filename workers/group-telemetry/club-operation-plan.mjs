import {
  enc,
  fail,
  matches,
  id,
  object,
  text,
  bool,
  choice,
  keys,
  ids,
  instant,
  calendarWindow,
  location,
} from "./club-validation.mjs";

function validateSubmission(allowEmptyResponse) {
  return (result) => {
    if (result === null && allowEmptyResponse) return;
    object(result);
    if (
      result.error ||
      !result.success ||
      !Number.isInteger(result.success.status_code) ||
      result.success.status_code < 200 ||
      result.success.status_code >= 300
    )
      fail("schema_drift");
  };
}

function planBan(provider, op, plan, target) {
  plan.path = `${provider.base}/bans${op.kind === "unban_member" ? `/${target}` : ""}`;
  plan.method = op.kind === "ban_member" ? "POST" : "DELETE";
  plan.body = op.kind === "ban_member" ? { userId: op.targetUserId } : undefined;
  plan.permissions = ["group-members-manage", "group-bans-manage"];
  plan.validate = (result) => {
    provider.scoped(result);
    if (result.groupId !== provider.groupId || result.userId !== op.targetUserId) fail("schema_drift");
    id(result.id, "gmem");
  };
}

function planRole(provider, op, plan, target) {
  plan.roleIds = [id(op.roleId, "grol")];
  plan.path = `${provider.base}/members/${target}/roles/${enc(op.roleId)}`;
  plan.method = op.kind === "assign_role" ? "PUT" : "DELETE";
  plan.permissions = ["group-members-manage", "group-roles-assign"];
  plan.validate = (result) => {
    const granted = ids(result, "grol");
    if (
      granted.some((roleId) => roleId.toLowerCase() === op.roleId.toLowerCase()) !==
      (op.kind === "assign_role")
    )
      fail("schema_drift");
  };
}

function planMember(provider, op, plan) {
  keys(op, [
    "kind",
    "targetUserId",
    ...(op.kind === "assign_role" || op.kind === "remove_role" ? ["roleId"] : []),
  ]);
  id(op.targetUserId, "usr");
  const target = enc(op.targetUserId);
  if (["approve_request", "reject_request"].includes(op.kind)) {
    plan.path = `${provider.base}/requests/${target}`;
    plan.method = "PUT";
    plan.body = { action: op.kind === "approve_request" ? "accept" : "reject" };
    plan.permissions = ["group-invites-manage"];
  }
  if (op.kind === "invite_member") {
    plan.path = `${provider.base}/invites`;
    plan.method = "POST";
    plan.body = { userId: op.targetUserId };
    plan.permissions = ["group-invites-manage"];
  }
  if (op.kind === "cancel_member_invite") {
    plan.path = `${provider.base}/invites/${target}`;
    plan.method = "DELETE";
    plan.permissions = ["group-invites-manage"];
  }
  if (op.kind === "remove_member") {
    plan.path = `${provider.base}/members/${target}`;
    plan.method = "DELETE";
    plan.permissions = ["group-members-manage", "group-members-remove"];
  }
  if (op.kind === "ban_member" || op.kind === "unban_member") planBan(provider, op, plan, target);
  if (op.kind === "assign_role" || op.kind === "remove_role") planRole(provider, op, plan, target);
}

function validatePostVersion(op) {
  if (
    op.kind !== "publish_post" &&
    (typeof op.expectedUpdatedAt !== "string" ||
      !Number.isFinite(Date.parse(op.expectedUpdatedAt)) ||
      !Number.isSafeInteger(op.postPageOffset) ||
      op.postPageOffset < 0 ||
      op.postPageOffset > 10_000_000)
  )
    fail("invalid_input");
}

function planPost(provider, op, plan) {
  keys(op, [
    "kind",
    ...(op.kind !== "publish_post" ? ["postId", "expectedUpdatedAt", "postPageOffset"] : []),
    ...(op.kind !== "delete_post"
      ? ["title", "text", "visibility", "sendNotification", "imageId", "roleIds"]
      : []),
  ]);
  validatePostVersion(op);
  plan.path = `${provider.base}/posts${op.kind !== "publish_post" ? `/${enc(id(op.postId, "not"))}` : ""}`;
  plan.method = op.kind === "publish_post" ? "POST" : op.kind === "edit_post" ? "PUT" : "DELETE";
  plan.permissions = ["group-announcement-manage"];
  if (op.kind !== "delete_post") {
    // Local abuse bounds, not claims about undocumented provider limits.
    plan.body = {
      title: text(op.title, 200),
      text: text(op.text, 10000),
      visibility: choice(op.visibility, ["public", "group"]),
      sendNotification: bool(op.sendNotification),
    };
    if (op.imageId !== undefined) plan.body.imageId = id(op.imageId, "file");
    if (op.roleIds !== undefined) {
      plan.roleIds = ids(op.roleIds, "grol");
      plan.body.roleIds = plan.roleIds;
      if (plan.roleIds.length && op.visibility !== "group") fail();
    }
    plan.validate = (result) => {
      provider.scoped(result);
      id(result.id, "not");
      if (
        result.groupId !== provider.groupId ||
        (op.postId && result.id !== op.postId) ||
        typeof result.title !== "string" ||
        typeof result.text !== "string"
      )
        fail("schema_drift");
    };
  }
}

function planInstance(provider, op, plan) {
  keys(op, [
    "kind",
    "worldId",
    "access",
    "region",
    "ageGated",
    "roleIds",
    "calendarEntryId",
    "queueEnabled",
  ]);
  plan.path = "/instances";
  plan.method = "POST";
  plan.body = {
    worldId: id(op.worldId, "wrld"),
    type: "group",
    ownerId: provider.groupId,
    groupAccessType: choice(op.access, ["members", "plus", "public"]),
    region: choice(op.region, ["us", "use", "eu", "jp"]),
  };
  plan.permissions = [
    op.access === "members"
      ? "group-instance-open-create"
      : op.access === "plus"
        ? "group-instance-plus-create"
        : "group-instance-public-create",
  ];
  if (op.ageGated !== undefined) {
    plan.body.ageGate = bool(op.ageGated);
    if (op.ageGated) plan.permissions.push("group-instance-age-gated-create");
  }
  if (op.queueEnabled !== undefined) plan.body.queueEnabled = bool(op.queueEnabled);
  if (op.roleIds !== undefined) {
    plan.roleIds = ids(op.roleIds, "grol");
    plan.body.roleIds = plan.roleIds;
    if (plan.roleIds.length) {
      if (op.access !== "members") fail();
      plan.permissions.push("group-instance-restricted-create");
    }
  }
  if (op.calendarEntryId !== undefined) {
    plan.body.calendarEntryId = id(op.calendarEntryId, "cal");
    plan.permissions.push("group-instance-calendar-link");
  }
  plan.validate = (result) => provider.validateDestination(result, op.worldId, result?.instanceId);
}

function planDestination(provider, op, plan) {
  keys(op, [
    "kind",
    "worldId",
    "instanceId",
    ...(op.kind === "invite_to_instance" ? ["targetUserId", "messageSlot"] : []),
  ]);
  const destination = location(provider.groupId, op.worldId, op.instanceId);
  if (op.kind === "close_instance") {
    plan.path = `/instances/${enc(op.worldId)}:${enc(op.instanceId)}?hardClose=false`;
    plan.method = "DELETE";
    plan.permissions = ["group-instance-manage"];
    plan.validate = (result) => provider.validateDestination(result, op.worldId, op.instanceId);
  } else {
    plan.path = `/invite/${enc(id(op.targetUserId, "usr"))}`;
    plan.method = "POST";
    plan.body = { instanceId: destination };
    if (op.messageSlot !== undefined) {
      if (!Number.isInteger(op.messageSlot) || op.messageSlot < 0 || op.messageSlot > 11) fail();
      plan.body.messageSlot = op.messageSlot;
    }
    plan.validate = (result) => {
      object(result);
      id(result.id, "not");
      if (
        result.type !== "invite" ||
        typeof result.receiverUserId !== "string" ||
        result.receiverUserId.toLowerCase() !== op.targetUserId.toLowerCase() ||
        typeof result.senderUserId !== "string" ||
        result.senderUserId.toLowerCase() !== provider.expectedUserId.toLowerCase()
      )
        fail("schema_drift");
    };
  }
}

function planCalendarWrite(provider, op, plan) {
  const update = op.kind === "update_calendar_event";
  keys(op, [
    "kind",
    ...(update ? ["calendarEventId"] : []),
    "title",
    "description",
    "startsAt",
    "endsAt",
    "imageUrl",
    "accessType",
  ]);
  plan.path = update
    ? `${provider.calendarBase}/${enc(id(op.calendarEventId, "cal"))}/event`
    : `${provider.calendarBase}/event`;
  plan.method = update ? "PUT" : "POST";
  // No member notification from any calendar write.
  plan.body = {
    title: text(op.title, 64),
    description: text(op.description, 2000),
    startsAt: instant(op.startsAt),
    endsAt: instant(op.endsAt),
    accessType: choice(op.accessType, ["group"]),
    category: "other",
    sendCreationNotification: false,
  };
  if (Date.parse(plan.body.endsAt) <= Date.parse(plan.body.startsAt)) fail();
  if (op.imageUrl !== undefined) plan.imageUrl = text(op.imageUrl, 2048);
  plan.permissions = ["group-calendar-manage"];
  plan.validate = (result) => {
    object(result);
    if (
      !matches(result.id, "cal") ||
      (update && result.id.toLowerCase() !== op.calendarEventId.toLowerCase()) ||
      (result.ownerId !== undefined && result.ownerId !== provider.groupId)
    )
      fail("schema_drift");
  };
}

function planCalendarDelete(provider, op, plan) {
  keys(op, ["kind", "calendarEventId"]);
  plan.path = `${provider.calendarBase}/${enc(id(op.calendarEventId, "cal"))}`;
  plan.method = "DELETE";
  plan.permissions = ["group-calendar-manage"];
  plan.validate = (result) => {
    if (result !== null) object(result);
  };
}

export function planOperation(provider, op) {
  object(op, "invalid_input");
  const targetKinds = [
    "approve_request",
    "reject_request",
    "invite_member",
    "cancel_member_invite",
    "remove_member",
    "ban_member",
    "unban_member",
    "assign_role",
    "remove_role",
  ];
  const allowEmptyResponse = [
    "approve_request",
    "reject_request",
    "invite_member",
    "delete_calendar_event",
  ].includes(op.kind);
  const plan = {
    path: undefined,
    method: undefined,
    body: undefined,
    imageUrl: undefined,
    permissions: [],
    roleIds: [],
    validate: validateSubmission(allowEmptyResponse),
    allowEmptyResponse,
  };
  if (targetKinds.includes(op.kind)) {
    planMember(provider, op, plan);
  } else if (["publish_post", "edit_post", "delete_post"].includes(op.kind)) {
    planPost(provider, op, plan);
  } else if (op.kind === "create_instance") {
    planInstance(provider, op, plan);
  } else if (op.kind === "close_instance" || op.kind === "invite_to_instance") {
    planDestination(provider, op, plan);
  } else if (op.kind === "create_calendar_event" || op.kind === "update_calendar_event") {
    planCalendarWrite(provider, op, plan);
  } else if (op.kind === "delete_calendar_event") {
    planCalendarDelete(provider, op, plan);
  } else if (op.kind === "list_calendar_events") {
    calendarWindow(op);
  } else fail("unsupported_operation");
  return plan;
}
