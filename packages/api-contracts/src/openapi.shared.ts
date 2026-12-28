import { type z } from "zod";
import { type ZodOpenApiResponsesObject } from "zod-openapi";
import { type oauthApiScopes } from "./auth";
import { ApiProblemSchema } from "./schemas";

type JsonSchema = z.ZodType;

export const jsonContent = (schema: JsonSchema) => ({
  "application/json": {
    schema,
  },
});

export const binaryBodySchema = {
  type: "string",
  format: "binary",
} as const;

export const binaryContent = (...mediaTypes: string[]) =>
  Object.fromEntries(mediaTypes.map((mediaType) => [mediaType, { schema: binaryBodySchema }]));

export const publicReadProblemResponses = {
  "400": {
    description: "The request was malformed or used an unsupported bearer-token location.",
    content: jsonContent(ApiProblemSchema),
  },
  "404": {
    description: "The requested public resource was not found.",
    content: jsonContent(ApiProblemSchema),
  },
  "429": {
    description: "The request exceeded a rate limit.",
    headers: {
      "Retry-After": {
        description: "Delay in seconds before retrying.",
        schema: {
          type: "integer",
          minimum: 1,
        },
      },
    },
    content: jsonContent(ApiProblemSchema),
  },
} satisfies ZodOpenApiResponsesObject;

export function problemResponse(description: string) {
  return { description, content: jsonContent(ApiProblemSchema) };
}

type Security = Array<Record<string, string[]>>;

function bearerOrOAuth(scope: (typeof oauthApiScopes)[number]): Security {
  return [{ bearerAuth: [] }, { oauth2: [scope] }];
}

export const optionalPublicReadSecurity: Security = [...bearerOrOAuth("public:read"), {}];
export const authenticatedPublicReadSecurity = bearerOrOAuth("public:read");
export const profileReadSecurity = bearerOrOAuth("profile:read");
export const profileWriteSecurity = bearerOrOAuth("profile:write");
export const profileContributeSecurity = bearerOrOAuth("profile:contribute");
export const communityReadSecurity = bearerOrOAuth("community:read");
export const eventsReadSecurity = bearerOrOAuth("events:read");
export const eventsWriteSecurity = bearerOrOAuth("events:write");
export const timeParseSecurity: Security = [{ bearerAuth: [] }];
export const assetsWriteSecurity = bearerOrOAuth("assets:write");
export const developerReadSecurity = bearerOrOAuth("developer:read");
export const developerWriteSecurity = bearerOrOAuth("developer:write");
