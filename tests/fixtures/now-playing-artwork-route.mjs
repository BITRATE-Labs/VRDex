import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import sharp from "sharp";

const root = process.cwd();
const route = "apps/web/src/app/api/v0/profiles/[slug]/assets/[assetId]/file/route.ts";
const modules = new Map([
  ["@convex-generated-api", 'export const api = { profileAssets: { getPublicAssetForStorage: "asset" } };'],
  ["@/lib/server/convex-http", "export const convexHttpClient = () => ({ query: async () => globalThis.fixtureAsset });"],
  ["@/lib/server/profile-asset-storage", `
    export const isProfileAssetStorageConfigured = () => true;
    export const getProfileAssetObject = async () => ({ body: globalThis.fixtureBytes });
  `],
  ["@/lib/server/api-v0", `
    export const rejectBearerTokenQuery = () => null;
    export const rejectInvalidOrRateLimitedPublicApiRequest = async () => null;
  `],
]);

async function loadRoute(output) {
  await build({
    entryPoints: [path.join(root, route)],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
    plugins: [{
      name: "local-fixture",
      setup(builder) {
        builder.onResolve({ filter: /^(@convex-generated-api$|@\/lib\/server\/)/ }, ({ path: id }) => {
          if (modules.has(id)) return { path: id, namespace: "fixture" };
          const source = path.join(root, "apps/web/src", id.slice(2) + ".ts");
          return { path: pathToFileURL(source).href, external: true };
        });
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: id }) => ({
          contents: modules.get(id), loader: "js",
        }));
      },
    }],
  });
  return import(pathToFileURL(output).href);
}

async function withArtworkServer(get, check) {
  let routeError;
  const server = createServer(async (req, res) => {
    try {
      const response = await get(new Request("http://localhost" + req.url), {
        params: Promise.resolve({ slug: "dj", assetId: "asset" }),
      });
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body);
    } catch (error) {
      // Keep the original exception in the test process, never in the HTTP response.
      routeError = error;
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const url = `http://127.0.0.1:${address.port}/api/v0/profiles/dj/assets/asset/file?revision=1&brand=wordmark-v1-512`;
    await check(async () => {
      const response = await fetch(url);
      if (routeError) throw routeError;
      return response;
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function checkArtwork(request) {
  const asset = {
    nowPlayingEligible: true,
    revision: "1",
    storageKey: "fixture",
    mimeType: "image/png",
    byteSize: globalThis.fixtureBytes.length,
  };
  globalThis.fixtureAsset = asset;
  const first = await request();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(first.headers.get("content-type"), "image/png");
  const bytes = Buffer.from(await first.arrayBuffer());
  assert.equal((await sharp(bytes).metadata()).width, 512);
  for (const replacement of [null, { ...asset, nowPlayingEligible: false }, { ...asset, revision: "2" }]) {
    globalThis.fixtureAsset = replacement;
    assert.equal((await request()).status, 404);
  }
}

const scratch = await mkdtemp(path.join(tmpdir(), "vrdex-artwork-route-"));
try {
  const { GET } = await loadRoute(path.join(scratch, "route.mjs"));
  // Match the Next web app launch directory when loading the traced canonical logo.
  process.chdir(path.join(root, "apps/web"));
  globalThis.fixtureBytes = await sharp({
    create: { width: 512, height: 512, channels: 4, background: "#546478" },
  }).png().toBuffer();
  await withArtworkServer(GET, checkArtwork);
} finally {
  process.chdir(root);
  await rm(scratch, { recursive: true, force: true });
}
