import { execFileSync } from "node:child_process";

export function runMcpProbe(script: string) {
  return execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      TSX_TSCONFIG_PATH: "apps/web/tsconfig.json",
    },
  });
}

export function jsonBodyFromProbe(output: string) {
  const payload = output.trim().split(/\r?\n/).slice(1).join("\n");
  const eventData = payload
    .split(/\r?\n/)
    .find((line) => line.startsWith("data: "))
    ?.slice("data: ".length);

  return JSON.parse(eventData ?? payload) as {
    result?: {
      tools?: Array<{
        _meta?: unknown;
        annotations?: unknown;
        name?: string;
        outputSchema?: unknown;
      }>;
    };
  };
}
