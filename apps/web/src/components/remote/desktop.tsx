"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { message } from "@/lib/api";
import type { Prefs } from "@/lib/prefs";
import type { PointerShape } from "@remotemorrow/protocol";
import type { RemoteSession } from "@/lib/remote/session";
import { cx, useFeedback } from "../ui";
import { useSession } from "./hooks";

const BUTTONS = ["left", "middle", "right", "back", "forward"] as const;
const MODIFIER = /^(Control|Shift|Alt|Meta)/;
const MOVE_EVERY = 2;
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

export type CaptureState = "released" | "capturing" | "captured" | "releasing";

function cssPointer(shape: PointerShape): string {
  if ("css" in shape) return shape.css;
  const canvas = Object.assign(document.createElement("canvas"), { width: shape.width, height: shape.height });
  const pixels = Uint8ClampedArray.from(atob(shape.image), (c) => c.charCodeAt(0));
  canvas.getContext("2d")!.putImageData(new ImageData(pixels, shape.width), 0, 0);
  return `url(${canvas.toDataURL()}) ${shape.hotX} ${shape.hotY}, default`;
}

/** Shows the remote screen and turns everything done on it into input for the remote computer. */
export function Desktop({ session, scale, captured, clipboardOn, muted, hidden, onCaptureStateChange }: {
  session: RemoteSession; scale: Prefs["scale"]; captured: boolean; clipboardOn: boolean; muted: boolean; hidden: boolean;
  onCaptureStateChange?: (state: CaptureState) => void;
}) {
  const { granted, device, clipboard, reconnecting, stats, displays, displayId } = useSession(session);
  const { toast } = useFeedback();
  const video = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const enabled = !!granted?.control && captured && !hidden;
  const clip = useRef<{ last: string | null; pending: string | null; refused: boolean }>({ last: null, pending: null, refused: false });

  const [captureState, setCaptureState] = useState<CaptureState>("released");
  const captureRef = useRef<CaptureState>("released");
  const setCapture = useCallback((state: CaptureState) => {
    captureRef.current = state;
    setCaptureState(state);
    onCaptureStateChange?.(state);
  }, [onCaptureStateChange]);

  const seqRef = useRef(0);
  const virtualPos = useRef({ x: 0.5, y: 0.5 });

  useEffect(() => {
    video.current!.srcObject = session.media;
    void video.current!.play().catch(() => {});
  }, [session]);

  useEffect(() => {
    if (!enabled) {
      if (captureRef.current !== "released") {
        if (document.pointerLockElement === surface.current) document.exitPointerLock();
        session.input({ t: "release" });
        session.input({ t: "smooth_cancel" });
        setCapture("released");
      }
      return;
    }
    surface.current?.focus();
  }, [enabled, session, setCapture]);

  // In capture mode, the remote OS cursor is always shown in the video stream (never drawn locally).
  // We call drawPointer(false) so the host keeps its cursor in the picture.
  useEffect(() => {
    if (!enabled) return;
    void session.drawPointer(false);
    return () => void session.drawPointer(false);
  }, [enabled, session]);

  // ---- clipboard -----------------------------------------------------------------------------

  const canSend = clipboardOn && (clipboard === "bidirectional" || clipboard === "to_remote");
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
        c.pending = text;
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

  // ---- smooth click response handling --------------------------------------------------------

  useEffect(() => {
    session.onSmoothClickDone = (seq) => {
      if (seq === seqRef.current && captureRef.current === "capturing") {
        setCapture("captured");
      }
    };
    session.onCursorPos = (x, y) => {
      virtualPos.current = { x, y };
    };
    return () => {
      session.onSmoothClickDone = () => {};
      session.onCursorPos = () => {};
    };
  }, [session, setCapture]);

  // ---- pointer lock state tracking -----------------------------------------------------------

  useEffect(() => {
    const onChange = () => {
      if (document.pointerLockElement !== surface.current && captureRef.current === "captured") {
        session.input({ t: "release" });
        setCapture("released");
      }
    };
    document.addEventListener("pointerlockchange", onChange);
    document.addEventListener("pointerlockerror", onChange);
    return () => {
      document.removeEventListener("pointerlockchange", onChange);
      document.removeEventListener("pointerlockerror", onChange);
    };
  }, [session, setCapture]);

  // ---- auto-release on blur / visibility change / disconnect ---------------------------------

  useEffect(() => {
    if (!enabled) return;
    const release = () => {
      if (captureRef.current === "released") return;
      if (document.pointerLockElement === surface.current) document.exitPointerLock();
      session.input({ t: "smooth_cancel" });
      session.input({ t: "release" });
      setCapture("released");
    };
    const onBlur = () => release();
    const onVisibility = () => { if (document.hidden) release(); };
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      release();
    };
  }, [enabled, session, setCapture]);

  // ---- capture click handler (click inside viewport to capture) ------------------------------

  useEffect(() => {
    const el = surface.current!, v = video.current!;
    if (!enabled) return;

    const locate = (e: { clientX: number; clientY: number }) => {
      const r = v.getBoundingClientRect();
      if (!v.videoWidth || !r.width) return null;
      const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      const w = v.videoWidth * s, h = v.videoHeight * s;
      const x = (e.clientX - r.left - (r.width - w) / 2) / w, y = (e.clientY - r.top - (r.height - h) / 2) / h;
      return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)), inside: x >= 0 && x <= 1 && y >= 0 && y <= 1 };
    };

    const onCaptureClick = (e: PointerEvent) => {
      if (captureRef.current !== "released") return;
      const p = locate(e);
      const button = BUTTONS[e.button];
      if (!p || !p.inside || !button) return;
      e.preventDefault();
      e.stopPropagation();
      el.focus({ preventScroll: true });

      virtualPos.current = { x: p.x, y: p.y };
      const seq = ++seqRef.current;
      session.input({ t: "smooth_click", x: p.x, y: p.y, button, seq });
      setCapture("capturing");

      // Request Pointer Lock — the click is the required user gesture.
      try {
        const result = el.requestPointerLock();
        if (result && typeof (result as any).catch === "function") {
          (result as Promise<void>).catch(() => {
            // Pointer Lock denied — fall back: go directly to captured without lock.
            if (captureRef.current === "capturing") setCapture("captured");
          });
        }
      } catch {
        if ((captureRef as { current: string }).current === "capturing") setCapture("captured");
      }
    };

    el.addEventListener("pointerdown", onCaptureClick);
    return () => el.removeEventListener("pointerdown", onCaptureClick);
  }, [enabled, session, setCapture]);

  // ---- captured mode: forward input via Pointer Lock -----------------------------------------

  useEffect(() => {
    const el = surface.current!, v = video.current!;
    if (!enabled) return;
    const state = captureState;
    if (state !== "captured" && state !== "capturing") return;

    const swapCommand = isMac() && device?.os !== "macos";
    const down = new Set<string>();
    let sentAt = 0;
    let turn: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;

    const videoScale = () => {
      const r = v.getBoundingClientRect();
      if (!v.videoWidth || !r.width) return null;
      const s = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
      return { w: v.videoWidth * s, h: v.videoHeight * s };
    };

    const flushMove = () => {
      turn = undefined;
      const { x, y } = virtualPos.current;
      sentAt = performance.now();
      session.input({ t: "move", x, y }, "pointer");
      clearTimeout(settle);
      settle = setTimeout(() => session.input({ t: "move", x: virtualPos.current.x, y: virtualPos.current.y }), 30);
    };

    const onMove = (e: MouseEvent) => {
      if (document.pointerLockElement !== el) return;
      // During capturing state, mouse movement cancels the smooth animation.
      if (captureRef.current === "capturing" && (e.movementX !== 0 || e.movementY !== 0)) {
        session.input({ t: "smooth_cancel" });
        setCapture("captured");
      }
      if (captureRef.current !== "captured") return;

      const vs = videoScale();
      if (!vs) return;
      const pos = virtualPos.current;
      pos.x = Math.max(0, Math.min(1, pos.x + e.movementX / vs.w));
      pos.y = Math.max(0, Math.min(1, pos.y + e.movementY / vs.h));

      const wait = sentAt + MOVE_EVERY - performance.now();
      if (wait <= 0) flushMove();
      else turn ??= setTimeout(flushMove, wait);
    };

    const onButton = (e: MouseEvent) => {
      if (document.pointerLockElement !== el) return;
      if (captureRef.current !== "captured") return;
      const button = BUTTONS[e.button];
      if (!button) return;
      e.preventDefault();
      const isDown = e.type === "mousedown";
      const { x, y } = virtualPos.current;
      session.input({ t: "button", x, y, button, down: isDown });
    };

    const onWheel = (e: WheelEvent) => {
      if (document.pointerLockElement !== el) return;
      if (captureRef.current !== "captured") return;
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
      if (captureRef.current !== "captured" && captureRef.current !== "capturing") return;

      // Ctrl+Alt release combo: intercept locally, do not forward to remote.
      if ((e.code === "AltLeft" || e.code === "AltRight") && e.ctrlKey ||
          (e.code === "ControlLeft" || e.code === "ControlRight") && e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        // Cancel smooth animation if in progress.
        if (captureRef.current === "capturing") {
          session.input({ t: "smooth_cancel" });
        }
        // Release all remote keys and exit pointer lock.
        releaseAll();
        if (document.pointerLockElement === el) document.exitPointerLock();
        setCapture("released");
        return;
      }

      if (captureRef.current !== "captured") return;
      if (e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      const code = mapped(e.code);
      if (!e.code) {
        if (e.key.length === 1) session.input({ t: "text", text: e.key });
        return;
      }
      if (code === "KeyV" && (e.ctrlKey || (swapCommand && e.metaKey)) && !e.repeat) {
        pasting = pushClipboard().then((sent) => (sent ? new Promise<void>((r) => setTimeout(r, 40 + (session.state.stats.rttMs ?? 0))) : undefined)).then(() => press(code, true));
      } else press(code, true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (captureRef.current !== "captured") return;
      e.preventDefault();
      e.stopPropagation();
      const code = mapped(e.code);
      void pasting.then(() => {
        press(code, false);
        if (e.code.startsWith("Meta") && isMac()) for (const k of [...down]) if (!MODIFIER.test(k)) press(k, false);
      });
    };
    const noMenu = (e: Event) => { if (document.pointerLockElement === el) e.preventDefault(); };

    document.addEventListener("mousemove", onMove);
    document.addEventListener("mousedown", onButton);
    document.addEventListener("mouseup", onButton);
    el.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    el.addEventListener("contextmenu", noMenu);

    return () => {
      clearTimeout(turn);
      clearTimeout(settle);
      if (captureRef.current === "captured") releaseAll();
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mousedown", onButton);
      document.removeEventListener("mouseup", onButton);
      el.removeEventListener("wheel", onWheel);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      el.removeEventListener("contextmenu", noMenu);
    };
  }, [enabled, captureState, session, device?.os, pushClipboard, setCapture]);

  const display = displays.find((d) => d.id === displayId);
  const isCaptured = captureState === "captured" || captureState === "capturing";
  return (
    <div className={cx("relative min-h-0 min-w-0 flex-1", hidden && "hidden")}>
      <div ref={surface} tabIndex={0} role="application"
        aria-label={`Screen of ${device?.name}. ${isCaptured ? "Keyboard and mouse go to the remote computer. Press Ctrl+Alt to release." : enabled ? "Click inside to capture mouse and keyboard." : "View only."}`}
        data-testid="surface"
        className={cx("h-full w-full touch-none rounded-md outline-none focus-visible:outline-1 focus-visible:outline-blue-500", scale === "actual" ? "overflow-auto" : "overflow-hidden", enabled && !isCaptured && "cursor-pointer")}>
        <video ref={video} autoPlay playsInline muted={muted} disablePictureInPicture data-testid="remote-video"
          className={cx("rounded-md", scale === "fit" ? "h-full w-full object-contain" : "max-w-none")} style={scale === "actual" && display ? { width: display.width / devicePixelRatio, height: display.height / devicePixelRatio } : undefined} />
      </div>
      {enabled && !isCaptured && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <span className="rounded-full bg-black/70 px-3 py-1 text-xs text-white/80">Click inside to capture · Ctrl+Alt to release</span>
        </div>
      )}
      {isCaptured && (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center">
          <span className="rounded-b-md bg-black/60 px-3 py-0.5 text-[11px] text-white/70">Press Ctrl+Alt to release cursor</span>
        </div>
      )}
      {(reconnecting || !stats.width) && <div role="status" className="absolute inset-0 grid place-items-center rounded-md bg-black/60"><span className="rounded-md bg-stage-2 px-4 py-2">{reconnecting ? "Connection interrupted. Reconnecting..." : "Waiting for the picture..."}</span></div>}
    </div>
  );
}

export const errorToast = (toast: (t: string, tone?: "ok" | "bad") => void) => (e: unknown) => toast(message(e), "bad");
