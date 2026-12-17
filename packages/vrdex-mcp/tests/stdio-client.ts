import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type JsonRpcMessage = {
  error?: unknown;
  id?: number | string | null;
  jsonrpc: "2.0";
  method?: string;
  params?: unknown;
  result?: unknown;
};

export function startStdio(options: {
  cwd: string;
  env: NodeJS.ProcessEnv;
  protocolLabel?: string;
}) {
  const child = spawn(process.execPath, ["--import", "tsx", "packages/vrdex-mcp/src/stdio.ts"], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  const messages: JsonRpcMessage[] = [];
  const stderr: string[] = [];

  lines.on("line", (line) => {
    messages.push(JSON.parse(line) as JsonRpcMessage);
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.push(chunk.toString("utf8"));
  });

  function send(message: JsonRpcMessage) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function request(id: number, method: string, params: unknown, toolName?: string) {
    send({ jsonrpc: "2.0", id, method, params });
    return new Promise<JsonRpcMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        lines.off("line", check);
        const label = options.protocolLabel ? `${toolName ?? options.protocolLabel} ` : "";
        reject(new Error(`Timed out waiting for ${label}JSON-RPC response ${id}. stderr: ${stderr.join("")}`));
      }, 10_000);

      function check() {
        const message = messages.find((item) => item.id === id);
        if (message !== undefined) {
          lines.off("line", check);
          clearTimeout(timeout);
          resolve(message);
        }
      }

      lines.on("line", check);
      check();
    });
  }

  function initialize(clientInfo: { name: string; version: string }) {
    return request(1, "initialize", {
      capabilities: {},
      clientInfo,
      protocolVersion: "2025-06-18",
    });
  }

  function listTools() {
    send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
    return request(2, "tools/list", {});
  }

  async function call(id: number, name: string, toolArgs: Record<string, unknown>) {
    const response = await request(id, "tools/call", { arguments: toolArgs, name }, name);
    assert.equal(Boolean(response.error), false, `${name} returned a JSON-RPC error`);
    return response;
  }

  async function expectCleanExit() {
    const exited = new Promise<number | null>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("stdio did not exit on EOF")), 5_000);
      child.once("exit", (code) => {
        clearTimeout(timeout);
        resolve(code);
      });
    });
    child.stdin.end();
    assert.equal(await exited, 0);
  }

  function close() {
    child.stdin.end();
    child.kill();
    lines.close();
  }

  return { initialize, listTools, call, expectCleanExit, close };
}
