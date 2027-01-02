const SIGNAL_RATE_WINDOW_MS = 10_000;
const SIGNAL_RATE_LIMIT = 240;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isValidPeerSignal(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || typeof value.kind !== "string") return false;
  if (value.kind === "init") return typeof value.sessionId === "string" && UUID_PATTERN.test(value.sessionId);
  if (value.kind !== "signal" || typeof value.sessionId !== "string" || !UUID_PATTERN.test(value.sessionId) ||
      !isRecord(value.message) || typeof value.message.type !== "string") return false;
  const message = value.message;
  if (message.type === "offer" || message.type === "answer") {
    return isRecord(message.payload) &&
      message.payload.type === message.type &&
      typeof message.payload.sdp === "string" &&
      message.payload.sdp.length > 0 && message.payload.sdp.length <= 32 * 1024;
  }
  if (message.type === "ice") {
    return isRecord(message.payload) &&
      typeof message.payload.candidate === "string" &&
      message.payload.candidate.length <= 4 * 1024;
  }
  return false;
}

export function allowSignal(client: { signalWindowStarted: number; signalCount: number }, now = Date.now()) {
  if (now - client.signalWindowStarted >= SIGNAL_RATE_WINDOW_MS) {
    client.signalWindowStarted = now;
    client.signalCount = 0;
  }
  client.signalCount += 1;
  return client.signalCount <= SIGNAL_RATE_LIMIT;
}

export function isAllowedOrigin(origin: string | undefined, allowedOrigins: Set<string>) {
  return typeof origin === "string" && allowedOrigins.has(origin);
}
