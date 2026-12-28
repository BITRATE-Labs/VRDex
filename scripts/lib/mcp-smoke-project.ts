import type { ChildProcess } from "node:child_process";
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

export type RunResult = {
  code: number | null;
  stderr: string;
  stdout: string;
};

/** Callers pipe both streams and choose their platform-specific process launcher. */
export function runSmokeProcess(
  launch: () => ChildProcess,
  command: string,
  timeoutMs: number,
  terminate: (child: ChildProcess) => void = (child) => { child.kill(); },
) {
  return new Promise<RunResult>((resolve, reject) => {
    const child = launch();
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      terminate(child);
      reject(new Error(`${command} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    child.stdout!.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr!.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (timedOut) {
        return;
      }
      resolve({
        code,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
  });
}
