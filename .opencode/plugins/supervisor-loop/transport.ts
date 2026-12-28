import { exec, execFile } from "node:child_process"
import { promisify } from "node:util"
import { normalizeName } from "../supervisor-loop-core.mjs"
import { appendInbox, isObject } from "./state"

const SUPERVISOR_LOOP_SOURCE = "supervisor-loop"
const INTERNAL_VISIBILITY = "internal"
const execAsync = promisify(exec)
const execFileAsync = promisify(execFile)

export async function safeToast(
  client: any,
  message: string,
  variant: "info" | "success" | "warning" | "error"
): Promise<void> {
  try {
    await client.tui.publish({
      body: {
        type: "tui.toast.show",
        properties: {
          message,
          variant,
          duration: 2600,
        },
      },
    })
  } catch {
    // ignore
  }
}

export async function appLog(
  client: any,
  level: "debug" | "info" | "warn" | "error",
  message: string,
  extra?: Record<string, unknown>
): Promise<void> {
  try {
    await client.app.log({
      body: {
        service: "supervisor-loop",
        level,
        message,
        extra,
      },
    })
  } catch {
    // ignore
  }
}

function promptHeaders(directory: string): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(process.env.OPENCODE_SERVER_USERNAME && process.env.OPENCODE_SERVER_PASSWORD
      ? {
          Authorization: `Basic ${Buffer.from(
            `${process.env.OPENCODE_SERVER_USERNAME}:${process.env.OPENCODE_SERVER_PASSWORD}`
          ).toString("base64")}`,
        }
      : process.env.OPENCODE_SERVER_PASSWORD
        ? { Authorization: `Bearer ${process.env.OPENCODE_SERVER_PASSWORD}` }
        : {}),
    "x-opencode-directory": encodeURIComponent(directory),
  }
}

export async function sessionPromptCompat(
  client: any,
  serverUrl: URL,
  directory: string,
  sessionID: string,
  body: { parts: any[]; noReply?: boolean }
): Promise<any> {
  // Try SDK request shapes in order. Only an acknowledged prompt stops fallback.
  const attempts = [
    {
      via: "sdk:path:id",
      prompt: () => client.session.prompt({ path: { id: sessionID }, query: { directory }, body }),
    },
    {
      via: "sdk:path:sessionID",
      prompt: () => client.session.prompt({ path: { sessionID }, query: { directory }, body }),
    },
    { via: "sdk:flat", prompt: () => client.session.prompt({ sessionID, directory, ...body }) },
  ]
  for (const { via, prompt } of attempts) {
    try {
      const response = await prompt()
      const summary = summarizePromptAck(response)
      if (summary.infoID || summary.partsCount) return { ...(isObject(response) ? response : {}), __via: via }
    } catch {
      // Try the next shape before the direct HTTP fallback.
    }
  }

  const url = new URL(`/session/${encodeURIComponent(sessionID)}/message`, serverUrl)
  url.searchParams.set("directory", directory)

  const response = await fetch(url, {
    method: "POST",
    headers: promptHeaders(directory),
    body: JSON.stringify(body),
  })

  if (!response.ok) {
    const text = await response.text().catch(() => "")
    throw new Error(`direct session message POST failed: ${response.status} ${text.slice(0, 300)}`)
  }

  const text = await response.text().catch(() => "")
  let parsed: any = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = { __rawText: text.slice(0, 500) }
  }

  if (isObject(parsed)) {
    parsed.__via = "direct:http"
    parsed.__httpStatus = response.status
  }

  return parsed
}

function makeTextPart(
  text: string,
  kind: string,
  options?: { internal?: boolean; synthetic?: boolean }
): Record<string, unknown> {
  const internal = options?.internal !== false
  const synthetic = options?.synthetic !== false
  return {
    type: "text",
    text,
    synthetic,
    metadata: {
      source: SUPERVISOR_LOOP_SOURCE,
      ...(internal ? { visibility: INTERNAL_VISIBILITY } : {}),
      kind,
    },
  }
}

export function makeInternalTextPart(text: string, kind: string): Record<string, unknown> {
  return makeTextPart(text, kind, { internal: true, synthetic: true })
}

export function makeVisiblePrimaryInstructionPart(text: string): Record<string, unknown> {
  const value = normalizeName(text)
  const visibleText = value.startsWith("[Supervisor]") ? value : `[Supervisor] ${value}`
  return makeTextPart(visibleText, "primary-instruction", { internal: false, synthetic: false })
}

export function summarizePromptAck(response: any): Record<string, unknown> {
  const data = response?.data ?? response?.fields ?? response
  const info = data?.info
  return {
    via: normalizeName(data?.__via),
    httpStatus: data?.__httpStatus,
    infoSessionID: normalizeName(info?.sessionID),
    infoID: normalizeName(info?.id),
    infoRole: normalizeName(info?.role),
    partsCount: Array.isArray(data?.parts) ? data.parts.length : 0,
    topLevelKeys: isObject(data) ? Object.keys(data).slice(0, 12) : [],
  }
}

function unwrapResponse<T>(response: any): T {
  const unwrapped = response?.data ?? response?.fields ?? response
  return (unwrapped?.messages ?? unwrapped) as T
}

function extractJsonObject(text: string): any {
  if (typeof text !== "string") return null
  const start = text.indexOf("{")
  if (start < 0) return null
  try {
    return JSON.parse(text.slice(start))
  } catch {
    return null
  }
}

async function sessionMessagesExportFallback(directory: string, sessionID: string): Promise<any[]> {
  try {
    const stdout =
      process.platform === "win32"
        ? (
            await execAsync(`opencode export ${sessionID}`, {
              cwd: directory,
              encoding: "utf8",
              windowsHide: true,
              maxBuffer: 128 * 1024 * 1024,
            })
          ).stdout
        : (
            await execFileAsync("opencode", ["export", sessionID], {
              cwd: directory,
              encoding: "utf8",
              windowsHide: true,
              maxBuffer: 128 * 1024 * 1024,
            })
          ).stdout

    const parsed = extractJsonObject(stdout)
    const messages = parsed?.messages
    const out = Array.isArray(messages) ? messages : []
    try {
      await appendInbox(
        directory,
        `debug export-fallback ${sessionID}`,
        JSON.stringify(
          {
            ok: true,
            count: out.length,
          },
          null,
          2
        )
      )
    } catch {
      // ignore
    }
    return out
  } catch (error) {
    try {
      await appendInbox(
        directory,
        `debug export-fallback ${sessionID}`,
        JSON.stringify(
          {
            error: error instanceof Error ? error.message : String(error),
          },
          null,
          2
        )
      )
    } catch {
      // ignore
    }
    return []
  }
}

export function summarizeRecentMessages(messages: any[]): Array<{ id: string; role: string; parts: number }> {
  if (!Array.isArray(messages)) return []
  return messages.slice(-5).map((message) => ({
    id: normalizeName(message?.info?.id),
    role: normalizeName(message?.info?.role),
    parts: Array.isArray(message?.parts) ? message.parts.length : 0,
  }))
}

export async function sessionMessagesCompat(
  client: any,
  directory: string,
  sessionID: string,
  limit = 300
): Promise<any[]> {
  const attempts = [
    () => client.session.messages({ path: { id: sessionID }, query: { directory, limit } }),
    () => client.session.messages({ path: { sessionID }, query: { directory, limit } }),
    () => client.session.messages({ sessionID, directory, limit }),
  ]
  for (const messages of attempts) {
    try {
      const data = unwrapResponse<any[]>(await messages())
      if (Array.isArray(data)) return data
    } catch {
      // Exhaust SDK options before reading the session export.
    }
  }
  const exported = await sessionMessagesExportFallback(directory, sessionID)
  if (exported.length <= limit) return exported
  return exported.slice(-limit)
}
