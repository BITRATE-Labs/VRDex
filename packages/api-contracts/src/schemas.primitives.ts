import * as z from "zod/v4";

export const absoluteUrl = z.url();

export const safeHttpUrl = z
  .url()
  .max(2_048)
  .refine((value) => {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
  }, "URL must use HTTP or HTTPS without embedded credentials.");

export const absoluteOrRootRelativeUrl = z
  .union([absoluteUrl, z.string().regex(/^\/(?!\/)/)])
  .meta({
    description: "An absolute URL or a same-origin root-relative URL.",
    id: "AbsoluteOrRootRelativeUrl",
  });

export const slug = z.string().min(1).max(160);

export const timestampMs = z.number().int().nonnegative();

export const EventDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}, "Expected a valid calendar date");
