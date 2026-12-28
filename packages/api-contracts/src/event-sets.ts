import { z } from "zod";
import { PublicEventMediaLinkSchema } from "./schemas";
import { selectaRoomCode, selectaRoomIdPattern } from "./selecta-room";
import { MAX_AUDIBLE_SPANS, SetTimelineSchema, listeningPage } from "./set-timeline";

const id = z.string().min(1).max(128).meta({ id: "PublicEntityId" });
const ms = z.number().int().meta({ id: "UnixMilliseconds" });
const artist = z.strictObject({
  label: z.string(),
  profile: z.strictObject({ id, slug: z.string().min(1) }).optional(),
}).meta({ id: "PublicSetArtist" });
export const SetRecordingSummarySchema = z.strictObject({
  id,
  artistId: id,
  url: z.string().refine(value => listeningPage(value) === value),
  entryCount: z.number().int().min(0).max(MAX_AUDIBLE_SPANS),
}).meta({ id: "SetRecordingSummary" });
export const PublicSetRoomSchema = z.strictObject({
  id: z.string().regex(selectaRoomIdPattern),
  code: z.string().regex(/^[A-Z0-9]{6}$/),
}).refine(room => room.code === selectaRoomCode(room.id))
  .meta({ id: "PublicSetRoom", description: "Off by default. A listed Selecta room during this set. Use the full ID for matching and listener links. The six-character Selecta code can collide." });
const summary = z.strictObject({
  id,
  position: z.number().int().nonnegative(),
  displayLabel: z.string(),
  roleLabel: z.string().optional(),
  startAt: ms,
  endAt: ms.optional(),
  artists: z.array(artist).max(8),
  recordings: z.array(SetRecordingSummarySchema).max(8),
  room: PublicSetRoomSchema.optional(),
}).meta({ id: "PublicSetSummary" });
const recording = SetRecordingSummarySchema.extend({ timeline: SetTimelineSchema.optional() })
  .refine(item => item.entryCount === (item.timeline?.entries.length ?? 0))
  .meta({ id: "PublicSetRecording" });

const event = z.strictObject({ eventId: id, slug: z.string().min(1), title: z.string() });
const onAir = z.strictObject({
  setId: id,
  observedAt: ms,
  expiresAt: ms,
  playbackLinks: z.array(PublicEventMediaLinkSchema.strict()).min(1),
}).refine(item => item.expiresAt > item.observedAt && item.expiresAt - item.observedAt <= 15_000)
  .meta({ id: "PublicSetObservation" });
export const PublicEventSetsSchema = event.extend({
  sets: z.array(summary),
  onAir: onAir.optional(),
}).refine(item => !item.onAir || item.sets.some(set => set.id === item.onAir?.setId))
  .meta({ id: "PublicEventSets", description: "Confirmed timed lineup rows. The optional program observation expires even if the client cannot refresh." });

export const PublicEventSetSchema = event.extend({
  set: summary.extend({ recordings: z.array(recording).max(8) }).meta({ id: "PublicSetDetails" }),
}).meta({ id: "PublicEventSet", description: "One confirmed timed set, with any public recordings and selected audible spans." });

export type PublicEventSets = z.infer<typeof PublicEventSetsSchema>;
export type PublicEventSet = z.infer<typeof PublicEventSetSchema>;
export type SetRecordingSummary = z.infer<typeof SetRecordingSummarySchema>;
