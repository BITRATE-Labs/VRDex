import { z, eventIntakeOperations, type EventIntakeOperation } from "@vrdex/api-contracts";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { convexAuthToken, viewerQuery } from "./auth";
import { convexHttpClient } from "./convex-http";
import { createEventIntakeCommands, eventIntakeErrorResponse } from "./event-intake-api";
import { createEventPosterHandlers } from "./event-poster-storage";
import { preparePersonalDiscordSource, type PersonalPreparationInput } from "./discord-personal-intake";

const envelope = z.strictObject({ operation: z.enum(["extract", "poster_upload_begin", "poster_upload_complete", "artwork_select", "poster_read", "discord_source_prepare"]), input: z.unknown() });
const personalPreparation = z.strictObject({ draftId: z.string().min(1).max(200), expectedVersion: z.number().int().positive(), attachmentId: z.string().min(1).max(30).optional(), skipPoster: z.boolean().optional(), retry: z.boolean().optional() });
const source = z.strictObject({ posterAssetId: z.string().min(1).max(200) });
const headers = { "cache-control": "private, no-store" };
const problem = (status: number) => Response.json({ status }, { status, headers });
async function sessionActor() {
  const token = await convexAuthToken();
  if (!token) return null;
  const client = convexHttpClient();
  client.setAuth(token);
  return (await client.query(viewerQuery, {}))?.user.id ?? null;
}
async function intakeBody(request: Request) {
  // Bound bytes while streaming, including requests without Content-Length.
  const reader = request.body?.getReader();
  if (!reader) return problem(400);
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 64_000) {
      await reader.cancel();
      return problem(413);
    }
    chunks.push(value);
  }
  return chunks;
}

function parseIntakeCommand(chunks: Uint8Array[]) {
  let command: z.infer<typeof envelope>;
  let input: unknown;
  try {
    command = envelope.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    input =
      command.operation === "poster_read"
        ? source.parse(command.input)
        : command.operation === "discord_source_prepare"
          ? personalPreparation.parse(command.input)
          : eventIntakeOperations[command.operation].input.parse(command.input);
  } catch {
    return null;
  }
  return { command, input };
}

export function createWebsiteEventIntakeHandler(deps: {
  prepareDiscord?: (actorUserId: Id<"users">, input: PersonalPreparationInput) => Promise<unknown>;
  actor?: typeof sessionActor;
  commands?: (actorUserId: Id<"users">) => (operation: EventIntakeOperation, input: unknown) => Promise<unknown>;
  readPoster?: (actorUserId: Id<"users">, posterAssetId: Id<"eventPosterSources">) => Promise<string>;
} = {}) {
  return async (request: Request) => {
    try {
      if (request.headers.get("origin") !== new URL(request.url).origin) return problem(403);
      const actor = await (deps.actor ?? sessionActor)();
      if (!actor) return problem(401);
      const chunks = await intakeBody(request);
      if (chunks instanceof Response) return chunks;
      const parsed = parseIntakeCommand(chunks);
      if (!parsed) return problem(400);
      const { command, input } = parsed;
      if (command.operation === "discord_source_prepare") return Response.json(await (deps.prepareDiscord ?? preparePersonalDiscordSource)(actor, personalPreparation.parse(input)), { headers });
      if (command.operation === "poster_read") {
        const { posterAssetId } = source.parse(input);
        const dataUrl = await (deps.readPoster ?? ((id, poster) => createEventPosterHandlers({ authority: async () => ({ actorUserId: id }) }).readPoster(poster)))(actor, posterAssetId as Id<"eventPosterSources">);
        return Response.json({ dataUrl }, { headers });
      }
      const commands = deps.commands?.(actor) ?? createEventIntakeCommands({ actorUserId: actor });
      return Response.json(await commands(command.operation, input), { headers });
    } catch (error) { return eventIntakeErrorResponse(error); }
  };
}
