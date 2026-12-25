import { z } from "zod";

export const OS = z.enum(["windows", "macos", "linux"]);
export type OS = z.infer<typeof OS>;

/** What a controller may do. The host enforces these; the UI only reflects them. */
export const Permissions = z.object({
  control: z.boolean(),
  clipboard: z.boolean(),
  files: z.boolean(),
  audio: z.boolean(),
  /** Terminal, processes, power actions and logs. */
  system: z.boolean(),
  /** Block the keyboard and mouse at the remote computer while connected. */
  blockInput: z.boolean(),
});
export type Permissions = z.infer<typeof Permissions>;

export const FULL_PERMISSIONS: Permissions = {
  control: true, clipboard: true, files: true, audio: true, system: true, blockInput: true,
};
export const VIEW_ONLY: Permissions = {
  control: false, clipboard: false, files: false, audio: false, system: false, blockInput: false,
};

export const PERMISSION_LABELS: Record<keyof Permissions, string> = {
  control: "Full Mouse & Keyboard Control",
  clipboard: "Clipboard Synchronization",
  files: "File Transfer Access",
  audio: "Remote Audio Output",
  system: "Terminal & System Tools",
  blockInput: "Suppress Target Input (Optional)",
};

/** A permission is granted only when every party allows it. */
export function intersectPermissions(...sets: Permissions[]): Permissions {
  const out = { ...FULL_PERMISSIONS };
  for (const set of sets) {
    for (const key of Object.keys(out) as (keyof Permissions)[]) out[key] = out[key] && set[key];
  }
  // Blocking local input makes no sense without control of the machine.
  if (!out.control) out.blockInput = false;
  return out;
}

export const NoResponseAction = z.enum(["reject", "allow_with_pin", "lock"]);
export type NoResponseAction = z.infer<typeof NoResponseAction>;
export const ClipboardDirection = z.enum(["bidirectional", "to_remote", "from_remote"]);
export type ClipboardDirection = z.infer<typeof ClipboardDirection>;

/** Account-wide security policy, pushed to every host the account owns. */
export const Policy = z.object({
  requireLocalApproval: z.boolean(),
  noResponseAction: NoResponseAction,
  autoApprove: z.boolean().default(false),
  strictTwoFactor: z.boolean(),
  clipboardSync: z.boolean(),
  clipboardDirection: ClipboardDirection,
  inactivityTimeout: z.boolean(),
  inactivityMinutes: z.number().int().min(1).max(480),
});
export type Policy = z.infer<typeof Policy>;

export const DEFAULT_POLICY: Policy = {
  requireLocalApproval: false,
  noResponseAction: "reject",
  autoApprove: false,
  strictTwoFactor: false,
  clipboardSync: true,
  clipboardDirection: "bidirectional",
  inactivityTimeout: true,
  inactivityMinutes: 15,
};

export const APPROVAL_TIMEOUT_SECONDS = 30;

export const formatDeviceId = (id: string) => id.replace(/(\d{3})(\d{3})(\d{3})/, "$1-$2-$3");
export const digitsOnly = (value: string) => value.replace(/\D/g, "");

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${i === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h) return `${h}h ${pad(m)}m`;
  return m ? `${m}m ${pad(s % 60)}s` : `${s}s`;
}
