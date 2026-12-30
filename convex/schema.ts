import { accessTables } from "./schema.access";
import { claimTables, subscriptionTables } from "./schema.accounts";
import { broadcastTables } from "./schema.broadcast";
import { authorityTables, foundationTables, invitationTables } from "./schema.clubs";
import { discoveryTables, seedTables } from "./schema.discovery";
import { eventIntakeTables, eventTables } from "./schema.events";
import { libraryTables } from "./schema.library";
import { mediaTables } from "./schema.media";
import { operationsTables } from "./schema.operations";
import { profileTables, worldTables } from "./schema.profiles";
import { telemetryTables } from "./schema.telemetry";
import { defineSchema } from "convex/server";

export default defineSchema({
  ...foundationTables,
  ...profileTables,
  ...libraryTables,
  ...mediaTables,
  ...worldTables,
  ...eventIntakeTables,
  ...eventTables,
  ...broadcastTables,
  ...authorityTables,
  ...telemetryTables,
  ...accessTables,
  ...subscriptionTables,
  ...claimTables,
  ...operationsTables,
  ...seedTables,
  ...discoveryTables,
  ...invitationTables,
});
