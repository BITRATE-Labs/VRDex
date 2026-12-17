import { CheckboxField, Field, Input, Select, Textarea } from "@/components/ui/field";
import { type ProviderItem } from "./club-provider-read";
import { type ClubOperationPayload } from "./club-operation-model";

function roleIdsField(roleIds: string[] | undefined, onChange: (ids: string[]) => void) {
  return (
    <Field>
      VRChat role IDs
      <Input
        value={roleIds?.join(", ") ?? ""}
        onChange={(event) => onChange(event.target.value.split(/[\s,]+/).filter(Boolean))}
      />{" "}
    </Field>
  );
}

export function PayloadFields({
  payload,
  setPayload,
  roleOptions,
}: {
  payload: ClubOperationPayload;
  setPayload: (value: ClubOperationPayload) => void;
  roleOptions: ProviderItem[];
}) {
  function postFields() {
    if (!("title" in payload)) return null;
    return (
      <>
        <Field>
          Title
          <Input
            required
            maxLength={200}
            value={payload.title}
            onChange={(event) => setPayload({ ...payload, title: event.target.value })}
          />
        </Field>
        <Field>
          Post
          <Textarea
            required
            rows={6}
            maxLength={10000}
            value={payload.text}
            onChange={(event) => setPayload({ ...payload, text: event.target.value })}
          />
        </Field>
        <Field>
          Visibility
          <Select
            aria-label="Visibility"
            value={payload.visibility}
            onChange={(event) =>
              setPayload({
                ...payload,
                visibility: event.target.value as "public" | "group",
              })
            }
          >
            <option value="group">Group</option>
            <option value="public">Public</option>
          </Select>
        </Field>
        <CheckboxField
          checked={payload.sendNotification}
          onChange={(event) => setPayload({ ...payload, sendNotification: event.target.checked })}
        >
          Send notification
        </CheckboxField>
        <Field>
          Image ID
          <Input
            value={payload.imageId ?? ""}
            onChange={(event) =>
              setPayload({
                ...payload,
                imageId: event.target.value || undefined,
              })
            }
          />
        </Field>
        {roleIdsField(payload.roleIds, (roleIds) => setPayload({ ...payload, roleIds }))}
      </>
    );
  }
  function instanceFields() {
    if (payload.kind !== "create_instance") return null;
    return (
      <>
        <Field>
          Access
          <Select
            aria-label="Access"
            value={payload.access}
            onChange={(event) =>
              setPayload({
                ...payload,
                access: event.target.value as typeof payload.access,
              })
            }
          >
            <option value="members">Members</option>
            <option value="plus">Group plus</option>
            <option value="public">Public</option>
          </Select>
        </Field>
        <Field>
          Region
          <Select
            aria-label="Region"
            value={payload.region}
            onChange={(event) =>
              setPayload({
                ...payload,
                region: event.target.value as typeof payload.region,
              })
            }
          >
            <option value="us">US West</option>
            <option value="use">US East</option>
            <option value="eu">Europe</option>
            <option value="jp">Japan</option>
          </Select>
        </Field>
        <CheckboxField
          checked={payload.ageGated ?? false}
          onChange={(event) => setPayload({ ...payload, ageGated: event.target.checked })}
        >
          18+
        </CheckboxField>
        <CheckboxField
          checked={payload.queueEnabled ?? false}
          onChange={(event) => setPayload({ ...payload, queueEnabled: event.target.checked })}
        >
          Queue enabled
        </CheckboxField>
        {roleIdsField(payload.roleIds, (roleIds) => setPayload({ ...payload, roleIds }))}
        <Field>
          VRChat calendar entry ID
          <Input
            value={payload.calendarEntryId ?? ""}
            onChange={(event) =>
              setPayload({
                ...payload,
                calendarEntryId: event.target.value || undefined,
              })
            }
          />
        </Field>
      </>
    );
  }
  return (
    <>
      {"targetUserId" in payload ? (
        <Field>
          Recipient VRChat user ID
          <Input
            required
            value={payload.targetUserId}
            onChange={(event) => setPayload({ ...payload, targetUserId: event.target.value })}
          />
        </Field>
      ) : null}
      {"roleId" in payload ? (
        <Field>
          VRChat role
          <Select
            aria-label="VRChat role"
            required
            value={
              roleOptions.find((role) => role.id.toLowerCase() === payload.roleId.toLowerCase())?.id ??
              payload.roleId
            }
            onChange={(event) => setPayload({ ...payload, roleId: event.target.value })}
          >
            <option value="">Select role</option>
            {roleOptions.map((role) => (
              <option value={role.id} key={role.id}>
                {role.name ?? role.id}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {postFields()}
      {"postId" in payload ? (
        <Field>
          Post ID
          <Input
            required
            value={payload.postId}
            onChange={(event) => setPayload({ ...payload, postId: event.target.value })}
          />
        </Field>
      ) : null}
      {"worldId" in payload ? (
        <Field>
          World ID
          <Input
            required
            value={payload.worldId}
            onChange={(event) => setPayload({ ...payload, worldId: event.target.value })}
          />
        </Field>
      ) : null}
      {"instanceId" in payload ? (
        <Field>
          Instance ID
          <Input
            required
            value={payload.instanceId}
            onChange={(event) => setPayload({ ...payload, instanceId: event.target.value })}
          />
        </Field>
      ) : null}
      {instanceFields()}
      {payload.kind === "invite_to_instance" ? (
        <Field>
          Message slot
          <Input
            type="number"
            min={0}
            max={11}
            value={payload.messageSlot ?? 0}
            onChange={(event) =>
              setPayload({
                ...payload,
                messageSlot: Number(event.target.value),
              })
            }
          />
        </Field>
      ) : null}
    </>
  );
}
