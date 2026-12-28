import { z } from "zod";
import { type ZodOpenApiObject } from "zod-openapi";
import { eventIntakeOperations } from "./event-intake";
import { jsonContent, problemResponse, publicReadProblemResponses } from "./openapi.shared";

export const eventIntakePaths: NonNullable<ZodOpenApiObject["paths"]> = {};
for (const [operation, contract] of Object.entries(eventIntakeOperations)) {
  const path = `/api/v0${contract.path}`;
  const pathNames = [...contract.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
  const bodyFields = Object.entries(contract.input.shape).filter(([name]) => !pathNames.includes(name));
  const body = z.strictObject(Object.fromEntries(bodyFields));
  const method = contract.method.toLowerCase() as "get" | "post" | "patch" | "delete";
  eventIntakePaths[path] ??= {};
  eventIntakePaths[path][method] = {
    operationId: `eventIntake_${operation}`,
    tags: ["Events"],
    summary: `Event intake ${operation.replaceAll("_", " ")}`,
    description: "Requires a user-scoped credential with events:contribute. No verified-email or community ownership requirement. Publication retries must preserve draftId, expectedVersion, and idempotencyKey.",
    security: [{ bearerAuth: [] }, { oauth2: ["events:contribute"] }],
    parameters: pathNames.map((name) => ({
      name,
      in: "path" as const,
      required: true,
      schema: { type: "string" as const },
    })),
    ...(contract.method === "GET" || contract.method === "DELETE"
      ? {}
      : { requestBody: { required: true, content: jsonContent(body) } }),
    responses: {
      "200": { description: "Actor-scoped result.", content: jsonContent(contract.output) },
      ...publicReadProblemResponses,
      "401": problemResponse("User credential required."),
      "403": problemResponse("Missing scope or actor authority."),
      "409": problemResponse("Stale version, changed idempotency input, or staff takeover."),
      "503": problemResponse("Response unavailable; read the draft before retrying and preserve the publication key and version."),
    },
  };
}

eventIntakePaths["/api/v0/event-intake/{draftId}"]!.patch = {
  ...eventIntakePaths["/api/v0/event-intake"]!.post!,
  operationId: "eventIntake_draft_patch",
  parameters: [{ name: "draftId", in: "path", required: true, schema: { type: "string" } }],
  requestBody: {
    required: true,
    content: jsonContent(z.strictObject({
      expectedVersion: z.number().int().positive(),
      patch: eventIntakeOperations.draft_save.input.shape.patch,
    })),
  },
};
