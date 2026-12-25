"use client";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { message } from "@/lib/api";
import type { Prefs } from "@/lib/prefs";
import type { PointerShape } from "@remotemorrow/protocol";
import type { RemoteSession } from "@/lib/remote/session";
import { cx, useFeedback } from "../ui";
import { useSession } from "./hooks";

const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;
const MODIFIER = /^(Control|Shift|Alt|Meta)/;
/** Mice report up to 1000 times a second. More often than this makes no visible difference. */
const MOVE_EVERY = 4;
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

function cssPointer(shape: PointerShape): string {
  if ("css" in shape) return shape.css;
  const canvas = Object.assign(document.createElement("canvas"), { width: shape.width, height: shape.height });
  const pixels = Uint8ClampedArray.from(atob(shape.image), (c) => c.charCodeAt(0));
  canvas.getContext("2d")!.putImageData(new ImageData(pixels, shape.width), 0, 0);
  return `url(${canvas.toDataURL()}) ${shape.hotX} ${shape.hotY}, default`;
}

/** Shows the remote screen and turns everything done on it into input for the remote computer. */
export function Desktop({ session, scale, captured, clipboardOn, muted, hidden }: { session: RemoteSession; scale: Prefs["scale"]; captured: boolean; clipboardOn: boolean; muted: boolean; hidden: boolean }) {
  const { granted, device, clipboard, reconnecting, stats, displays, displayId, pointer } = useSession(session);
  const { toast } = useFeedback();
  const video = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const active = !!granted?.control && captured && !hidden;
  const clip = useRef<{ last: string | null; pending: string | null; refused: boolean }>({ last: null, pending: null, refused: false });

  useEffect(() => {
    video.current!.srcObject = session.media;
    void video.current!.play().catch(() => {});
  }, [session]);
  useEffect(() => { if (active) surface.current?.focus(); }, [active]);
  useEffect(() => {
    if (!active) return;
    void session.drawPointer(true);
    return () => void session.drawPointer(false);
  }, [active, session]);
  const cursor = useMemo(() => (active && pointer ? cssPointer(pointer) : undefined), [active, pointer]);

  // ---- clipboard -----------------------------------------------------------------------------

  const canSend = clipboardOn && (clipboard === "bidirectional" || clipboard === "to_remote");
  /** Resolves true when new text went to the remote computer. */
  const pushClipboard = useCallback(async () => {
    const c = clip.current;
    if (!canSend || c.refused || !document.hasFocus()) return false;
    try {
      const text = await navigator.clipboard.readText();
      if (!text || text === c.last) return false;
      c.last = text;
      if (text.length > 1_000_000) return false;
      session.sendClipboard(text);
      return true;
    } catch {
      c.refused = true;
      toast("Your browser didn't allow reading the clipboard, so copied text won't reach the remote computer.", "bad");
      return false;
    }
  }, [canSend, session, toast]);
  useEffect(() => {
    const write = async (text: string) => {
      const c = clip.current;
      try {
        await navigator.clipboard.writeText(text);
        c.last = text;
        c.pending = null;
      } catch {
        c.pending = text; // Browsers only allow this while the page has focus. Try again when it does.
      }
    };
    session.onClipboard = (text) => { if (clipboardOn) void write(text); };
    const onFocus = () => void (clip.current.pending !== null ? write(clip.current.pending) : pushClipboard());
    addEventListener("focus", onFocus);
    return () => {
      removeEventListener("focus", onFocus);
      session.onClipboard = () => {};
    };
  }, [session, clipboardOn, pushClipboard]);

  // ---- mouse, keyboard and touch ---------------------------------------------------------------

  useEffect(() => {
    const el = surface.current!, v = video.current!;
    if (!active) return;
    const swapCommand = isMac() && device?.os !== "macos";
    const down = new Set<string>();
    let next: { clientX: number; clientY: number } | null = null;
    let sentAt = 0;
    let turn: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;

    const locate = (e: { clientX: number; clientY: number }) => {
      const r = v.getBoundingClientRect();
      if (!v.videoWidth || !r.width) return null;
      // object-fit: contain leaves bars on two sides. Measure from the picture itself.
      const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      const w = v.videoWidth * s, h = v.videoHeight * s;
      const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
      return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
    };
    const flush = () => {
      turn = undefined;
      const p = next && locate(next);
      next = null;
      if (!p) return;
      sentAt = performance.now();
      const { x, y } = p;
      session.input({ t: "move", x, y }, "pointer");
      // Movement may be dropped on a poor link. Where the pointer comes to rest may not.
      clearTimeout(settle);
      settle = setTimeout(() => session.input({ t: "move", x, y }), 90);
    };
    const onMove = (e: PointerEvent) => {
      next = { clientX: e.clientX, clientY: e.clientY };
      const wait = sentAt + MOVE_EVERY - performance.now();
      if (wait <= 0) flush();
      else turn ??= setTimeout(flush, wait);
    };
    const onButton = (isDown: boolean) => (e: PointerEvent) => {
      const p = locate(e), button = BUTTONS[e.button];
      if (!p || !button || (isDown && !p.inside)) return;
      e.preventDefault();
      if (isDown) {
        el.focus({ preventScroll: true });
        el.setPointerCapture(e.pointerId);
      }
      next = null;
      clearTimeout(settle);
      session.input({ t: "button", x: p.x, y: p.y, button, down: isDown });
    };
    const onDown = onButton(true), onUp = onButton(false);
    // Releasing a second button while the first is held arrives as a move in some browsers.
    let buttons = 0;
    const onChange = (e: PointerEvent) => {
      if (e.type === "pointermove" && e.button !== -1 && e.buttons !== buttons) (e.buttons > buttons ? onDown : onUp)(e);
      buttons = e.buttons;
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1;
      const clamp = (n: number) => Math.max(-5000, Math.min(5000, n * unit));
      session.input({ t: "wheel", dx: clamp(e.deltaX), dy: clamp(e.deltaY) });
    };
    const mapped = (code: string) => (swapCommand && code.startsWith("Meta") ? code.replace("Meta", "Control") : code);
    const press = (code: string, isDown: boolean) => {
      if (isDown) down.add(code);
      else if (!down.delete(code)) return;
      session.input({ t: "key", code, down: isDown });
    };
    const releaseAll = () => {
      down.clear();
      session.input({ t: "release" });
    };
    let pasting: Promise<void> = Promise.resolve();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      const code = mapped(e.code);
      if (!e.code) {
        if (e.key.length === 1) session.input({ t: "text", text: e.key });
        return;
      }
      if (code === "KeyV" && (e.ctrlKey || (swapCommand && e.metaKey)) && !e.repeat) {
        // The text has to arrive before the paste shortcut does, and they use different channels.
        pasting = pushClipboard().then((sent) => (sent ? new Promise<void>((r) => setTimeout(r, 80 + (session.state.stats.rttMs ?? 0))) : undefined)).then(() => press(code, true));
      } else press(code, true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const code = mapped(e.code);
      void pasting.then(() => {
        press(code, false);
        // macOS never reports letters released while Command is held, which would leave them stuck.
        if (e.code.startsWith("Meta") && isMac()) for (const k of [...down]) if (!MODIFIER.test(k)) press(k, false);
      });
    };
    const noMenu = (e: Event) => e.preventDefault();
    // Browsers hold ordinary movement back until they draw the next picture. Where they offer it, this one comes at once.
    const moves = "onpointerrawupdate" in window ? "pointerrawupdate" : "pointermove";
    el.addEventListener(moves, onMove as EventListener);
    el.addEventListener("pointermove", onChange);
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointerdown", onChange);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerup", onChange);
    el.addEventListener("pointercancel", releaseAll);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("keyup", onKeyUp);
    el.addEventListener("blur", releaseAll);
    el.addEventListener("contextmenu", noMenu);
    return () => {
      clearTimeout(turn);
      clearTimeout(settle);
      releaseAll();
      for (const [type, fn] of [[moves, onMove], ["pointermove", onChange], ["pointerdown", onDown], ["pointerdown", onChange], ["pointerup", onUp], ["pointerup", onChange], ["pointercancel", releaseAll], ["wheel", onWheel], ["keydown", onKeyDown], ["keyup", onKeyUp], ["blur", releaseAll], ["contextmenu", noMenu]] as [string, EventListener][]) el.removeEventListener(type, fn);
    };
  }, [active, session, device?.os, pushClipboard]);

  const display = displays.find((d) => d.id === displayId);
  return (
    <div className={cx("relative min-h-0 min-w-0 flex-1", hidden && "hidden")}>
      <div ref={surface} tabIndex={0} role="application" aria-label={`Screen of ${device?.name}. ${active ? "Keyboard and mouse go to the remote computer." : "View only."}`} data-testid="surface"
        className={cx("h-full w-full touch-none rounded-md outline-none focus-visible:outline-1 focus-visible:outline-blue-500", scale === "actual" ? "overflow-auto" : "overflow-hidden", active && "cursor-crosshair")} style={{ cursor }}>
        <video ref={video} autoPlay playsInline muted={muted} disablePictureInPicture data-testid="remote-video"
          className={cx("rounded-md", scale === "fit" ? "h-full w-full object-contain" : "max-w-none")} style={scale === "actual" && display ? { width: display.width / devicePixelRatio, height: display.height / devicePixelRatio } : undefined} />
      </div>
      {(reconnecting || !stats.width) && <div role="status" className="absolute inset-0 grid place-items-center rounded-md bg-black/60"><span className="rounded-md bg-stage-2 px-4 py-2">{reconnecting ? "Connection interrupted. Reconnecting..." : "Waiting for the picture..."}</span></div>}
    </div>
  );
}

export const errorToast = (toast: (t: string, tone?: "ok" | "bad") => void) => (e: unknown) => toast(message(e), "bad");
