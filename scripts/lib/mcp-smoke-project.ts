import { pathToFileURL } from "node:url";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export function createSmokeProject(prefix: string) {
  return mkdtemp(path.join(tmpdir(), prefix));
}

export async function writeClientSettings(projectDir: string, folder: string, filename: string, config: unknown) {
  const clientDir = path.join(projectDir, folder);
  await mkdir(clientDir, { recursive: true });
  await writeFile(path.join(clientDir, filename), `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

export function removeSmokeProject(projectDir: string) {
  return rm(projectDir, { force: true, recursive: true });
}

export function runSmokeCli(moduleUrl: string, main: () => Promise<void>) {
  if (process.argv[1] === undefined || moduleUrl !== pathToFileURL(process.argv[1]).href) return;
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
