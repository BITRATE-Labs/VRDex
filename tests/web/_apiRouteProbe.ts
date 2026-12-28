import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function runApiProbe(script: string) {
  return execFileSync(process.execPath, ["--import", "tsx", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: "apps/web/tsconfig.json",
      VRDEX_RATE_LIMIT_STORE: "memory",
    },
  });
}

export type QueryCredential = "token" | "api_token" | "access_token";

export type ApiRoute = {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  route: string;
  params?: Record<string, string>;
  body?: Record<string, unknown>;
};

// Each call starts a separate process so the route loads with its own in-memory rate limit store.
function probeRoute({ method, route, params, body }: ApiRoute, query?: QueryCredential) {
  let path = route;
  for (const [key, value] of Object.entries(params ?? {})) {
    path = path.replace(`[${key}]`, value);
  }
  const url = `https://app.example.test/api/v0/${path}${query ? `?${query}=secret` : ""}`;
  const options = method === "GET" ? "" : `, ${JSON.stringify({ method, body: JSON.stringify(body) })}`;
  const context = params ? `, { params: Promise.resolve(${JSON.stringify(params)}) }` : "";

  return runApiProbe(`
    import { ${method} } from "./apps/web/src/app/api/v0/${route}/route.ts";
    const response = await ${method}(new Request(${JSON.stringify(url)}${options})${context});
    console.log(response.status);
    console.log(JSON.stringify(await response.json()));
  `);
}

export function assertBearerRequired(route: ApiRoute) {
  const output = probeRoute(route);
  assert.match(output, /^401/m);
  assert.match(output, /"title":"Bearer token required"/);
}

export function assertQueryTokenRejected(route: ApiRoute, query: QueryCredential) {
  const output = probeRoute(route, query);
  assert.match(output, /^400/m);
  assert.match(output, /"title":"Bearer token query parameters are not allowed"/);
}
