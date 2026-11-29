import { fixtureNow } from "../../fixture-state";

// Synthetic status for the interactive, expanded operator fixture.
export function GET(request: Request) {
  if (process.env.VRDEX_ENABLE_PLAYWRIGHT_FIXTURES !== "true") {
    return new Response(null, { status: 404 });
  }

  const ids = new URL(request.url).searchParams.get("ids")?.split(",") ?? [];
  const statuses = {
    "source-aurora": ["vrcdn:aurora", "live"],
    "source-nova": ["twitch:nova", "offline"],
    "source-custom": ["twitch:custom", "live"],
  } as const;
  const known = Object.entries(statuses).filter(([id]) => ids.includes(id));
  const extras = ids.filter(id => /^source-extra-(?:[1-9]|1[0-2])$/.test(id));
  return Response.json(Object.fromEntries([
    ...known.map(([, [key, state]]) => [key, { state, observedAt: fixtureNow }]),
    ...extras.map(id => [`vrcdn:${id.slice("source-".length)}`, { state: "offline", observedAt: fixtureNow }]),
  ]));
}
