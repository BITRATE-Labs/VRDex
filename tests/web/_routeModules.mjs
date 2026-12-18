import { mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Use a separate probe process for each route so its module cache cannot escape the test.
export async function withRouteModules(sources, run) {
  const directory = mkdtempSync(join(tmpdir(), "vrdex-route-"));
  const files = new Map();
  let hooks;
  try {
    for (const [specifier, source] of Object.entries(sources)) {
      const file = join(directory, "mock-" + files.size + ".mjs");
      files.set(specifier, file);
      writeFileSync(file, source);
    }
    hooks = registerHooks({
      resolve(specifier, context, next) {
        const file = files.get(specifier);
        if (!file) return next(specifier, context);
        return { url: pathToFileURL(file).href, shortCircuit: true };
      },
    });
    return await run();
  } finally {
    hooks?.deregister();
    for (const file of files.values()) rmSync(file, { force: true });
    rmdirSync(directory);
  }
}
