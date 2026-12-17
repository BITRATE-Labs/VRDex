export const alice = "usr_11111111-1111-1111-1111-111111111111";
export const bob = "usr_22222222-2222-2222-2222-222222222222";

export function normalizeInvitationRecipients(recipients: readonly string[]) {
  const distinct = [...new Set(recipients.map((recipient) => recipient.toLowerCase()))];
  return {
    recipients: distinct,
    removedDuplicates: recipients.length - distinct.length,
  };
}
