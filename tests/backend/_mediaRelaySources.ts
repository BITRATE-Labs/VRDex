export function queuedRelaySource(streamId: string) {
  return {
    streamKey: `vrcdn/${streamId}/1`,
    streamId,
    inputFormat: "vrcdn_fmp4" as const,
    packagingVersion: 1 as const,
    state: "queued" as const,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}
