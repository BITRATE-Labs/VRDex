import { OwnershipLeaseSchema, parseSourceDescriptor } from "../src/contracts";
export function streamSource(streamId: string) {
  return parseSourceDescriptor({
    streamKey: `vrcdn/${streamId}/1`,
    streamId,
    inputFormat: "vrcdn_fmp4",
    packagingVersion: 1,
  });
}
export function ownerLease() {
  return OwnershipLeaseSchema.parse({
    streamKey: "vrcdn/Alpha/1",
    workerId: "one",
    epoch: 1,
    serverNow: 100000,
    expiresAt: 130000,
    renewAfterMs: 10000,
  });
}
