import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

interface TimelineProbe {
  server: Server;
  prefix: string;
  specFile: "create.spec.ts" | "cleanup.spec.ts";
  spec: string;
  timeout?: number;
  token?: string;
}

interface TimelineResult {
  backend: string;
  output: string;
  status: unknown[];
}

export async function runTimelineFixture(
  { server, prefix, specFile, spec, timeout, token }: TimelineProbe,
  verify: (result: TimelineResult) => Promise<void>,
) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const backend = `http://127.0.0.1:${address.port}`;
  const leasePath = join(
    tmpdir(),
    `vrdex-home-timeline-${createHash("sha256").update(backend).digest("hex")}.lock`,
  );
  let directory: string | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), prefix));
    await writeFile(
      join(directory, "playwright.config.mjs"),
      `export default ${JSON.stringify({
        testDir: directory,
        timeout: 5000,
        workers: 1,
        retries: 0,
        reporter: "list",
        outputDir: join(directory, "results"),
        use: { baseURL: backend },
      })};`,
    );
    await writeFile(
      join(directory, specFile),
      `
      import { test } from ${JSON.stringify(resolve("apps/web/e2e/home-timeline-fixture.ts"))};
      ${spec}
    `,
    );
    child = spawn(
      process.execPath,
      [
        resolve("apps/web/node_modules/@playwright/test/cli.js"),
        "test",
        "--config",
        join(directory, "playwright.config.mjs"),
      ],
      {
        env: {
          ...process.env,
          PLAYWRIGHT_CONVEX_URL: backend,
          VRDEX_HOME_FIXTURE_MANIFEST_DIR: join(directory, "manifests"),
          VRDEX_E2E_BROWSER_TOKEN: token ?? "local-playwright-token",
        },
        stdio: ["ignore", "pipe", "pipe"],
        timeout,
      },
    );
    let output = "";
    function capture(chunk: Buffer) {
      output += String(chunk);
    }
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    const status = await once(child, "close");
    await verify({ backend, output, status });
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "close");
    }
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await Promise.all([
      directory && rm(directory, { recursive: true, force: true }),
      rm(leasePath, { force: true }),
    ]);
  }
}
