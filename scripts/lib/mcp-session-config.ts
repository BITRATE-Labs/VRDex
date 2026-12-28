import { mcpEndpoint, trimTrailingSlashes } from "./mcp-url";
import path from "node:path";

export type Client = {
  cli: string;
  id: "cursor" | "vscode" | "windsurf";
  matrixClient: "cursor" | "devin-windsurf" | "vscode";
  name: string;
};

export type Options = {
  hostedQuery: string;
  hostedUrl?: string;
  matrixPath: string;
  outputDir: string;
  repoRoot: string;
  targetEnvironment: string;
};

export function hostedMcpUrl(rawUrl: string) {
  const url = mcpEndpoint(rawUrl);
  url.search = "";
  url.hash = "";

  return url.toString();
}

export function hostedOrigin(rawUrl: string) {
  const url = new URL(hostedMcpUrl(rawUrl));

  url.pathname = trimTrailingSlashes(url.pathname).replace(/\/mcp$/, "") || "/";

  return url.toString().replace(/\/$/, "");
}

function commandArg(value: string) {
  return JSON.stringify(value);
}

export function hostedDataArgs(options: Pick<Options, "hostedQuery">) {
  return `--hosted-data --hosted-query ${commandArg(options.hostedQuery)}`;
}

export function inspectorHostedDataArgs(options: Pick<Options, "hostedQuery">) {
  return `--hosted-data --query ${commandArg(options.hostedQuery)}`;
}

export function stdioTransport(repoRoot: string, apiBaseUrl: string) {
  return {
    args: [
      "pnpm",
      "--silent",
      "--dir",
      repoRoot.replaceAll("\\", "/"),
      "exec",
      "tsx",
      "packages/vrdex-mcp/src/stdio.ts",
    ],
    command: process.platform === "win32" ? "corepack.cmd" : "corepack",
    env: {
      VRDEX_API_BASE_URL: apiBaseUrl,
      VRDEX_MCP_OUTPUT_MODE: "compact",
    },
  };
}

export function localStdioDefinition(options: Pick<Options, "repoRoot" | "hostedUrl">) {
  return { ...stdioTransport(options.repoRoot, hostedOrigin(options.hostedUrl!)), name: "vrdex" };
}

export function hostedDefinition(options: Pick<Options, "hostedUrl">, tokenPlaceholder = false) {
  return {
    ...(tokenPlaceholder
      ? {
          headers: {
            Authorization: "Bearer <mcp-resource-token>",
          },
        }
      : {}),
    name: "vrdex",
    type: "http",
    url: hostedMcpUrl(options.hostedUrl!),
  };
}

export function geminiLocalSettings(options: Options) {
  const local = localStdioDefinition(options);

  return {
    mcp: {
      allowed: ["vrdex"],
    },
    mcpServers: {
      vrdex: {
        args: local.args,
        command: local.command,
        env: local.env,
        timeout: 600_000,
        trust: false,
      },
    },
  };
}

export function geminiHostedSettings(options: Options, tokenPlaceholder = false) {
  return {
    mcp: {
      allowed: ["vrdex"],
    },
    mcpServers: {
      vrdex: {
        ...(tokenPlaceholder
          ? {
              headers: {
                Authorization: "Bearer <mcp-resource-token>",
              },
            }
          : {}),
        httpUrl: hostedMcpUrl(options.hostedUrl!),
        timeout: 600_000,
        trust: false,
      },
    },
  };
}

export function psSingleQuote(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

export function installCommand(client: Client, outputDir: string, configFile: string, repoRoot: string, userDataKey: string) {
  const userDataDir = path.join(outputDir, "user-data", client.id, userDataKey);

  return [
    `$mcpJson = (Get-Content -Raw ${psSingleQuote(configFile)}).Trim().Replace('"', '\\"')`,
    [
      client.cli,
      "--user-data-dir",
      psSingleQuote(userDataDir),
      "--add-mcp",
      "$mcpJson",
      psSingleQuote(repoRoot),
    ].join(" "),
  ].join("\n");
}
