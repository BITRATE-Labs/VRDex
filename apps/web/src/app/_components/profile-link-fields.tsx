import { X } from "lucide-react";
import { detectProfileLinkType } from "@/lib/profile-link-detection";
import { labelForEditedDestination } from "@/lib/profile-link-label";
import {
  profileLinkHasCustomLabel,
  profileLinkPresentation,
} from "../../../../../convex/_profileLinkPresentation";
import { parseProfileLinkDestination } from "../../../../../convex/_profileLinkDestination";
import { ProfileDestinationArtwork } from "./profile-destination-artwork";
import { parseVrcdnStreamLinks } from "../../../../../convex/_vrcdnLinks";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldText, Input, Select } from "@/components/ui/field";
import {
  PROFILE_LINK_MAX_COUNT,
  PROFILE_LINK_TYPE_LABELS,
  profileLinkDestinationKey,
} from "../../../../../convex/_profileLinks";
import {
  isStreamingRole,
  partitionLinks,
  PRESET_ROLES,
  type ProfileFieldsDefaults,
  type ProfileFieldsType,
  type PositionedProfileLink,
} from "./profile-fields-model";

type RowProps = { link?: PositionedProfileLink; onRemove: () => void; onUrlChange: (url: string) => void };
function useLinkRow({ link, onUrlChange }: RowProps) {
  const [url, setUrl] = useState(link?.url ?? "");
  const unchanged =
    link !== undefined &&
    profileLinkDestinationKey({ type: link.type, url }) === profileLinkDestinationKey(link);
  const type = unchanged ? link.type : detectProfileLinkType(url);
  const [labelEdited, setLabelEdited] = useState(false);
  const [labelMode, setLabelMode] = useState<"automatic" | "custom">(() =>
    link && profileLinkHasCustomLabel(link) ? "custom" : "automatic",
  );
  const [customLabel, setCustomLabel] = useState(() =>
    link && profileLinkHasCustomLabel(link) ? (link.label ?? "") : "",
  );
  const target = parseProfileLinkDestination({ type, url });
  const display = profileLinkPresentation({ ...link, type, url, label: customLabel, labelMode });
  const automaticDisplay = profileLinkPresentation({ ...link, type, url, labelMode: "automatic" });
  const editableLabel =
    Boolean(target) || ["website", "other", "generic_store", "commissions", "woocommerce"].includes(type);
  function changeUrl(next: string) {
    const nextLabel = labelForEditedDestination(link, next, customLabel, labelEdited);
    const nextCustom = labelEdited
      ? labelMode === "custom"
      : Boolean(nextLabel && link && profileLinkHasCustomLabel(link));
    setCustomLabel(nextCustom ? nextLabel : "");
    setLabelMode(nextCustom ? "custom" : "automatic");
    setUrl(next);
    onUrlChange(next);
  }
  return {
    link,
    url,
    unchanged,
    type,
    labelEdited,
    setLabelEdited,
    labelMode,
    setLabelMode,
    customLabel,
    setCustomLabel,
    target,
    display,
    automaticDisplay,
    editableLabel,
    changeUrl,
  };
}
type Row = ReturnType<typeof useLinkRow>;

function submittedLabelMode({ editableLabel, labelMode, unchanged, link }: Row) {
  return editableLabel ? labelMode : unchanged ? (link?.labelMode ?? "") : "";
}

function OriginalLinkInputs({ row }: { row: Row }) {
  const { link, labelEdited, type } = row;
  return (
    <>
      <input name="linkLabelEdited" type="hidden" value={String(labelEdited)} />
      <input name="linkLabelMode" type="hidden" value={submittedLabelMode(row)} />
      <input name="linkType" type="hidden" value={type} />
      <input name="linkOriginalUrl" type="hidden" value={link?.url ?? ""} />
      <input name="linkOriginalType" type="hidden" value={link?.type ?? ""} />
      <input name="linkOriginalIndex" type="hidden" value={link?.originalIndex ?? -1} />
      <input name="linkHandle" type="hidden" value={link?.handle ?? ""} />
      <input name="linkPresentation" type="hidden" value={link?.presentation ?? ""} />
      <input name="linkSource" type="hidden" value={link?.source ?? ""} />
    </>
  );
}

function LinkDestination({ row }: { row: Row }) {
  const { link, target, display } = row;
  return (
    <>
      {target ? (
        <div className="flex min-w-0 items-center gap-3 py-1">
          <ProfileDestinationArtwork kind={target.kind} src={display.artworkUrl} />
          <span className="min-w-0 text-sm [overflow-wrap:anywhere]">
            <span className="block font-medium">{display.label}</span>
            <span className="block text-xs text-muted">{display.platform}</span>
          </span>
        </div>
      ) : null}
      {target && link?.destination?.targetKey === target.key && link.destination.status === "invalid" ? (
        <span className="text-sm text-danger" role="status">
          {target.kind === "discord_guild" ? "Invalid invite" : "Invalid link"}
        </span>
      ) : null}
    </>
  );
}

function LinkLabel({ row }: { row: Row }) {
  const {
    link,
    target,
    labelMode,
    customLabel,
    automaticDisplay,
    unchanged,
    editableLabel,
    setLabelEdited,
    setLabelMode,
    setCustomLabel,
  } = row;
  return (
    <>
      {editableLabel ? (
        <div className="flex items-end gap-2">
          <Field className="grow">
            <FieldText>Label</FieldText>
            <Input
              className="min-w-0"
              maxLength={120}
              name="linkLabel"
              placeholder={target ? automaticDisplay.label : undefined}
              value={customLabel}
              onChange={(event) => {
                setCustomLabel(event.target.value);
                setLabelEdited(true);
                setLabelMode(event.target.value.trim() ? "custom" : "automatic");
              }}
            />
          </Field>
          {target && labelMode === "custom" ? (
            <Button
              type="button"
              variant="secondary"
              className="mb-0.5 shrink-0"
              onClick={() => {
                setCustomLabel("");
                setLabelMode("automatic");
                setLabelEdited(true);
              }}
            >
              Reset label
            </Button>
          ) : null}
        </div>
      ) : (
        <input name="linkLabel" type="hidden" value={unchanged ? (link?.label ?? "") : ""} />
      )}
    </>
  );
}

function LinkRow(props: RowProps) {
  const row = useLinkRow(props);
  const { type, url, changeUrl } = row;
  const { onRemove } = props;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
      <div className="grid gap-2">
        <Field>
          <FieldText>{PROFILE_LINK_TYPE_LABELS[type]}</FieldText>
          <OriginalLinkInputs row={row} />
          <Input
            name="linkUrl"
            type="url"
            value={url}
            maxLength={2048}
            placeholder="https://"
            onChange={(event) => changeUrl(event.target.value)}
          />
        </Field>
        <LinkDestination row={row} />
        <LinkLabel row={row} />
      </div>
      <Button
        aria-label="Remove link"
        className="mt-6 size-11 shrink-0 p-0"
        type="button"
        variant="ghost"
        onClick={onRemove}
      >
        <X aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}

function streamCount(enabled: boolean, values: { vrcdn: string; twitch: string }) {
  if (!enabled) return 0;
  return Number(values.vrcdn.trim() !== "") + Number(values.twitch.trim() !== "");
}
export function useProfileLinks(defaults: ProfileFieldsDefaults, showStreamInputs: boolean) {
  const { featured, rows } = partitionLinks(defaults.links ?? [], showStreamInputs);
  // Role selection lives here rather than in the roles group, because the link
  // cap below depends on it: the stream fields serialize into the same array the
  // rows do, and counting only rows let a person fill both and add 20 more, then
  // have the whole save rejected for exceeding the cap.
  const [selectedRoles, setSelectedRoles] = useState<string[]>(() =>
    (defaults.roleTags ?? []).filter((role) => PRESET_ROLES.has(role)),
  );
  // Revealed by a streaming role, and kept open whenever the profile already
  // holds one of these links. Otherwise a DJ whose role tags never made it into
  // the record would open the editor to a hidden field and save away the stream
  // link it was holding -- exactly the shape of the 405 seeded profiles, where
  // the links are present and the roles are not visible.
  const showStreamFields =
    showStreamInputs &&
    (isStreamingRole(selectedRoles) || featured.vrcdn !== undefined || featured.twitch !== undefined);
  // Stream fields and rows feed one array, so the cap is shared. Existing
  // stream links are already counted; the reserve is for the empty ones, which
  // can still gain a link.
  //
  // Reserved rather than measured, because the inputs are uncontrolled and what
  // is typed in them is not React state. It can go negative when a hydrated
  // profile already holds more rows than the cap allows -- both consumers read
  // it as "no room", which is the honest answer.
  // Controlled, unlike the rows, because the link cap has to count them: the
  // stream fields and the rows serialize into one array, and reserving a slot
  // per rendered field made one free slot usable by Stream and by nothing else.
  const [streamValues, setStreamValues] = useState(() => ({
    vrcdn: featured.vrcdn ? (parseVrcdnStreamLinks(featured.vrcdn.url)?.streamId ?? featured.vrcdn.url) : "",
    twitch: featured.twitch?.url ?? "",
  }));
  // Stable ids rather than indices: the row inputs are uncontrolled, so keying
  // by index would shift the surviving rows' DOM values when one is removed.
  const linkRowSeq = useRef(rows.length);
  const [linkRows, setLinkRows] = useState<Array<{ id: number; link?: PositionedProfileLink; url: string }>>(
    () => rows.map((link, index) => ({ id: index, link, url: link.url })),
  );
  const [primaryGroupUrl, setPrimaryGroupUrl] = useState(defaults.primaryGroupUrl ?? "");
  const [primaryGroupChanged, setPrimaryGroupChanged] = useState(false);
  const groupUrls = [
    ...new Set(
      linkRows.map((row) => row.url).filter((url) => parseProfileLinkDestination(url)?.kind === "vrchat_group"),
    ),
  ];
  const filledStreamFields = streamCount(showStreamFields, streamValues);
  const atLinkCap = linkRows.length + filledStreamFields >= PROFILE_LINK_MAX_COUNT;

  function addLinkRow() {
    linkRowSeq.current += 1;
    setLinkRows((current) => [...current, { id: linkRowSeq.current, url: "" }]);
  }

  function removeLinkRow(rowId: number) {
    if (linkRows.find((row) => row.id === rowId)?.url === primaryGroupUrl) setPrimaryGroupUrl("");
    setLinkRows((current) => current.filter((row) => row.id !== rowId));
  }
  return {
    featured,
    selectedRoles,
    setSelectedRoles,
    showStreamFields,
    streamValues,
    setStreamValues,
    atLinkCap,
    groupUrls,
    primaryGroupChanged,
    setPrimaryGroupChanged,
    primaryGroupUrl,
    setPrimaryGroupUrl,
    linkRows,
    setLinkRows,
    addLinkRow,
    removeLinkRow,
  };
}
type ProfileLinks = ReturnType<typeof useProfileLinks>;

function PrimaryGroup({ links, defaults }: { links: ProfileLinks; defaults: ProfileFieldsDefaults }) {
  const { primaryGroupChanged, primaryGroupUrl, groupUrls, setPrimaryGroupChanged, setPrimaryGroupUrl } = links;
  return (
    <Field>
      Primary group
      <Select
        name={primaryGroupChanged ? "primaryGroupUrl" : undefined}
        value={
          groupUrls.includes(primaryGroupUrl)
            ? primaryGroupUrl
            : !primaryGroupChanged &&
                !defaults.primaryGroupSelectionDisabled &&
                !defaults.primaryGroupUrl &&
                groupUrls.length === 1
              ? groupUrls[0]
              : ""
        }
        onChange={(event) => {
          setPrimaryGroupChanged(true);
          setPrimaryGroupUrl(event.target.value);
        }}
      >
        <option value="">None</option>
        {groupUrls.map((url) => (
          <option key={url} value={url}>
            {url}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function ProfileLinkFields({
  links,
  profileType,
  defaults,
}: {
  links: ProfileLinks;
  profileType: ProfileFieldsType;
  defaults: ProfileFieldsDefaults;
}) {
  const { linkRows, primaryGroupUrl, setPrimaryGroupUrl, setLinkRows, atLinkCap, addLinkRow, removeLinkRow } =
    links;
  return (
    <div className="grid gap-3">
      <span className="text-sm font-medium">Links</span>
      {profileType === "community" ? <PrimaryGroup links={links} defaults={defaults} /> : null}
      {linkRows.map((row) => (
        <LinkRow
          key={row.id}
          link={row.link}
          onRemove={() => removeLinkRow(row.id)}
          onUrlChange={(url) => {
            if (row.url === primaryGroupUrl) setPrimaryGroupUrl("");
            setLinkRows((current) =>
              current.map((candidate) => (candidate.id === row.id ? { ...candidate, url } : candidate)),
            );
          }}
        />
      ))}

      {!atLinkCap ? (
        <div>
          <Button size="sm" type="button" variant="secondary" onClick={addLinkRow}>
            Add link
          </Button>
        </div>
      ) : null}
    </div>
  );
}
