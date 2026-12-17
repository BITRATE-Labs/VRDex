import { normalizeName } from "../supervisor-loop-core.mjs"

function identifyMessage(event: any) {
  const properties = event?.properties ?? {}
  const info = properties.info
  const nestedInfo = properties.message?.info
  const role = normalizeName(info?.role) || normalizeName(nestedInfo?.role) || normalizeName(properties.role)
  const sessionID =
    normalizeName(info?.sessionID) ||
    normalizeName(nestedInfo?.sessionID) ||
    normalizeName(properties.sessionID) ||
    normalizeName(properties.sessionId)
  return { role, sessionID }
}

function idlePollTarget(eventType: string, event: any) {
  const isIdle =
    eventType === "session.idle" ||
    (eventType === "session.status" && normalizeName(event?.properties?.status?.type).toLowerCase() === "idle")
  if (!isIdle) return null
  const sessionID =
    normalizeName(event?.properties?.sessionID) ||
    normalizeName(event?.properties?.sessionId) ||
    normalizeName(event?.properties?.id)
  return sessionID
}

export function pollTarget(eventType: string, event: any) {
  if (!eventType.startsWith("message.")) {
    const sessionID = idlePollTarget(eventType, event)
    if (sessionID === null) return null
    return { kind: "relay", sessionID, throttle: null, error: "Supervisor event poll failed", details: {} }
  }
  const { role, sessionID } = identifyMessage(event)
  if (role === "assistant")
    return {
      kind: "relay",
      sessionID,
      throttle: "assistant-relay",
      error: "Supervisor message-event poll failed",
      details: { role },
    }
  if (!sessionID) return null
  if (role === "user")
    return {
      kind: "awareness",
      sessionID,
      throttle: "user-awareness",
      error: "Supervisor user-awareness update failed",
      details: { role },
    }
  if (!role)
    return {
      kind: "awareness",
      sessionID,
      throttle: "ambiguous-awareness",
      error: "Supervisor ambiguous-message awareness update failed",
      details: {},
    }
  return null
}
