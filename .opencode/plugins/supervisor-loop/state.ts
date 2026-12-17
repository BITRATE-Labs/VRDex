import fs from "node:fs/promises"
import path from "node:path"
import { clampHistoryCount, makeLinkID, normalizeName, parseMode } from "../supervisor-loop-core.mjs"

const STATE_VERSION = 1

type RelayMode = "nudge" | "act"

export type Link = {
  id: string
  primarySessionID: string
  supervisorSessionID: string
  mode: RelayMode
  enabled: boolean
  historyCount: number
  lastRelayedPrimaryMessageID?: string
  lastObservedPrimaryUserMessageID?: string
  lastObservedPrimaryUserText?: string
  lastAwarePrimaryUserMessageID?: string
  createdAt: string
  updatedAt: string
  lastRelayedAt?: string
}

type LoopState = {
  version: number
  links: Link[]
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function getStatePath(projectDir: string): string {
  return path.join(projectDir, ".opencode", "state", "supervisor-loop.json")
}

export function getInboxPath(projectDir: string): string {
  return path.join(projectDir, ".opencode", "state", "supervisor-loop-inbox.md")
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object"
}

function readLink(row: unknown): Link | null {
  if (!isObject(row)) return null
  const primarySessionID = normalizeName(row.primarySessionID)
  const supervisorSessionID = normalizeName(row.supervisorSessionID)
  if (!primarySessionID || !supervisorSessionID) return null
  if (primarySessionID === supervisorSessionID) return null

  return {
    id: makeLinkID(primarySessionID, supervisorSessionID),
    primarySessionID,
    supervisorSessionID,
    mode: parseMode(row.mode),
    enabled: row.enabled !== false,
    historyCount: clampHistoryCount(Number(row.historyCount)),
    lastRelayedPrimaryMessageID: normalizeName(row.lastRelayedPrimaryMessageID) || undefined,
    lastObservedPrimaryUserMessageID: normalizeName(row.lastObservedPrimaryUserMessageID) || undefined,
    lastObservedPrimaryUserText: normalizeName(row.lastObservedPrimaryUserText) || undefined,
    lastAwarePrimaryUserMessageID: normalizeName(row.lastAwarePrimaryUserMessageID) || undefined,
    createdAt: typeof row.createdAt === "string" ? row.createdAt : nowIso(),
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : nowIso(),
    lastRelayedAt: typeof row.lastRelayedAt === "string" ? row.lastRelayedAt : undefined,
  }
}

export async function readState(projectDir: string): Promise<LoopState> {
  const filePath = getStatePath(projectDir)
  try {
    const raw = await fs.readFile(filePath, "utf8")
    const parsed = JSON.parse(raw)
    if (!isObject(parsed)) return { version: STATE_VERSION, links: [] }

    const linksRaw = Array.isArray(parsed.links) ? parsed.links : []
    const links: Link[] = []

    for (const row of linksRaw) {
      const link = readLink(row)
      if (link) links.push(link)
    }

    return {
      version: STATE_VERSION,
      links,
    }
  } catch {
    return { version: STATE_VERSION, links: [] }
  }
}

export async function writeState(projectDir: string, state: LoopState): Promise<void> {
  const filePath = getStatePath(projectDir)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, JSON.stringify(state, null, 2) + "\n", "utf8")
}

export async function appendInbox(projectDir: string, header: string, body: string): Promise<void> {
  const filePath = getInboxPath(projectDir)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const text = `\n\n## ${nowIso()} ${header}\n\n${String(body || "").trim()}\n\n---\n`
  await fs.appendFile(filePath, text, "utf8")
}

export async function readTail(filePath: string, maxBytes: number): Promise<string> {
  try {
    const buf = await fs.readFile(filePath)
    const tail = buf.length <= maxBytes ? buf : buf.subarray(buf.length - maxBytes)
    return tail.toString("utf8")
  } catch {
    return ""
  }
}

export function resolveLinkTarget(
  args: any,
  contextSessionID: string
): { primarySessionID: string; supervisorSessionID: string; ok: true } | { ok: false; error: string } {
  const providedPrimary = normalizeName(args.primarySessionID)
  const providedSupervisor = normalizeName(args.supervisorSessionID)

  if (!providedPrimary && !providedSupervisor) {
    return {
      ok: false,
      error: "provide at least one of primarySessionID or supervisorSessionID (the other defaults to current session)",
    }
  }

  const primarySessionID = providedPrimary || contextSessionID
  const supervisorSessionID = providedSupervisor || contextSessionID

  if (!primarySessionID || !supervisorSessionID) {
    return { ok: false, error: "primarySessionID and supervisorSessionID are required" }
  }

  if (primarySessionID === supervisorSessionID) {
    return {
      ok: false,
      error: "primarySessionID and supervisorSessionID must be different sessions",
    }
  }

  return {
    ok: true,
    primarySessionID,
    supervisorSessionID,
  }
}

export function shouldPollLink(link: Link, primarySessionID?: string): boolean {
  return link.enabled && (!primarySessionID || link.primarySessionID === primarySessionID)
}

export function updateTrackedPrimaryUser(link: Link, message: { id: string; text: string } | null): boolean {
  if (!message?.id) return false
  const nextText = normalizeName(message.text)
  if (
    link.lastObservedPrimaryUserMessageID === message.id &&
    normalizeName(link.lastObservedPrimaryUserText) === nextText
  ) {
    return false
  }
  link.lastObservedPrimaryUserMessageID = message.id
  link.lastObservedPrimaryUserText = nextText || undefined
  link.updatedAt = nowIso()
  return true
}
