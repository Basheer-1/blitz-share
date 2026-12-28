export type SignalMessage =
  | { type: "join"; roomId: string }
  | { type: "offer" | "answer" | "ice"; payload: Record<string, unknown> };

export type SignalEvent =
  | { type: "joined"; peerCount: number }
  | { type: "peer-joined" | "peer-left" | "room-expired" }
  | { type: "offer" | "answer" | "ice"; payload: Record<string, unknown> };

export const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
