# VRDex CI context

VRDex is a VRChat-first profiles, communities, and events platform. The Next.js app in `apps/web` renders public profiles, timelines, event pages, and media controls. Convex owns shared queries, mutations, identity, and permissions. A backend change can affect a browser check if it changes public data, access, routing, or playback.

Storybook runs component assertions and image comparisons. Public preview runs per-route Playwright assertions and, when requested, image comparisons. Public smoke runs broad route assertions and synthetic analytics checks. Their specs, baseline images, and fixtures are under `apps/web/e2e`; their component stories live with web source.

Restream workers and the Discord gateway contain native transport and service code. Operational changes confined to those services can be independent of browser evidence. Changes that affect media delivered to public pages, contracts consumed by the web app, or user-visible state can still require browser checks.
