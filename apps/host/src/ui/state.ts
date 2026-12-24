import type { AskInput, SessionView } from "../sessions.ts";

export interface UiState {
  version: string;
  server: string;
  online: boolean;
  paired: { name: string; publicId: string; owner: string } | null;
  /** The website asked for unattended access during pairing, so the PIN step comes next. */
  offerPin: boolean;
  unattended: boolean;
  paused: boolean;
  launchAtLogin: boolean;
  /** Runs as a Windows service, so it starts with Windows and reaches the sign-in screen. */
  service: boolean;
  accessCode: { code: string; expiresAt: string } | null;
  sessions: SessionView[];
  prompts: (Omit<AskInput, "seconds"> & { deadline: number })[];
  permissions: { screen: boolean; accessibility: boolean } | null;
}

export type UiAction =
  | { type: "pair"; code: string }
  | { type: "unpair" }
  | { type: "pin.set"; pin: string }
  | { type: "pin.clear" }
  | { type: "pin.skip" }
  | { type: "pause"; on: boolean }
  | { type: "login"; on: boolean }
  | { type: "code.create" }
  | { type: "code.revoke" }
  | { type: "answer"; sessionId: string; allow: boolean; permissions: AskInput["permissions"] }
  | { type: "end"; sessionId: string }
  | { type: "chat"; sessionId: string; text: string }
  | { type: "open"; what: "main" | "website" | "screen-settings" | "accessibility-settings" };
export type UiResult = { ok: true } | { ok: false; error: string };
