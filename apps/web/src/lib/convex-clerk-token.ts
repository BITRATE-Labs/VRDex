/** Preserve the existing integration on Clerk instances without session claims configured. */
export function convexClerkTokenOptions(claims: unknown): { template?: "convex" } {
  return claims !== null && typeof claims === "object" &&
    "aud" in claims && claims.aud === "convex" &&
    "email_verified" in claims && typeof claims.email_verified === "boolean"
    ? {}
    : { template: "convex" };
}
