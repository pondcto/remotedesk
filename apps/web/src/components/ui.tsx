"use client";
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ComponentProps, type ReactNode } from "react";
import { CircleCheck, LoaderCircle, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { FaApple, FaLinux, FaWindows } from "react-icons/fa6";
import type { OS } from "@remotemorrow/protocol";
import { buttonClass, cx, type Variant } from "@/lib/style";

export { buttonClass, cx };

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: Variant; icon?: LucideIcon; busy?: boolean; size?: "sm" | "md" }
export function Button({ variant, icon: Icon, busy, size, className, children, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx(buttonClass(variant, size), className)} disabled={disabled || busy} {...rest}>
      {busy ? <LoaderCircle size={size === "sm" ? 13 : 16} className="animate-spin" /> : Icon && <Icon size={size === "sm" ? 13 : 16} aria-hidden />}{children}
    </button>
  );
}
export function IconButton({ icon: Icon, label, className, ...rest }: { icon: LucideIcon; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" aria-label={label} title={label} className={cx("grid size-8 shrink-0 place-items-center rounded-md text-dim transition-colors hover:bg-panel-2 hover:text-ink disabled:opacity-40 disabled:pointer-events-none", className)} {...rest}><Icon size={17} /></button>;
}

export function Card({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx("rounded-xl border border-line bg-panel", className)}>
      {title && <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4"><h2 className="text-[15px] font-semibold">{title}</h2>{actions}</header>}
      {children}
    </section>
  );
}

const fieldClass = "w-full rounded-md border border-line bg-field/70 px-3 py-2 text-ink placeholder:text-slate-500 focus:border-blue-hi focus:outline-none";
export function Field({ label, hint, className, ...rest }: { label: string; hint?: ReactNode } & ComponentProps<"input">) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1.5 block font-medium">{label}</label>
      <input id={id} className={fieldClass} {...rest} />
      {hint && <p className="mt-1 text-xs text-dim">{hint}</p>}
    </div>
  );
}
export const Input = ({ className, ...rest }: ComponentProps<"input">) => <input className={cx(fieldClass, className)} {...rest} />;
export function Select({ className, children, ...rest }: ComponentProps<"select">) {
  return <select className={cx("rounded-md border border-line bg-field/70 px-2.5 py-1.5 text-ink focus:border-blue-hi focus:outline-none [&>option]:bg-panel", className)} {...rest}>{children}</select>;
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={cx("relative h-4.5 w-7.5 shrink-0 rounded-full transition-colors disabled:opacity-50", on ? "bg-blue" : "bg-slate-600")}>
      <span className={cx("absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white transition-transform", on && "translate-x-3")} />
    </button>
  );
}
export function Checkbox({ label, className, ...rest }: { label: ReactNode } & Omit<ComponentProps<"input">, "type">) {
  return <label className={cx("flex items-center gap-2.5", rest.disabled && "opacity-50", className)}><input type="checkbox" className="size-3.5 accent-brand-hi" {...rest} />{label}</label>;
}

const TONES = {
  ok: "bg-green-950/70 text-ok border-green-800/70", dim: "bg-slate-700/40 text-dim border-slate-600/60", warn: "bg-amber-950/60 text-warn border-amber-800/60", bad: "bg-red-950/60 text-bad border-red-900/70",
};
export function Badge({ tone = "dim", dot, children }: { tone?: keyof typeof TONES; dot?: boolean; children: ReactNode }) {
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap", TONES[tone])}>{dot && <span className="size-1.5 rounded-full bg-current" />}{children}</span>;
}
export const Dot = ({ tone = "ok" }: { tone?: "ok" | "warn" | "dim" }) => <span className={cx("inline-block size-1.5 shrink-0 rounded-full", { ok: "bg-green-500", warn: "bg-amber-400", dim: "bg-slate-500" }[tone])} />;

export function Alert({ tone = "bad", children }: { tone?: "bad" | "warn" | "ok" | "info"; children: ReactNode }) {
  const style = { bad: "border-red-900 bg-red-950/50 text-red-200", warn: "border-amber-800/70 bg-amber-950/40 text-amber-200", ok: "border-green-800 bg-green-950/50 text-green-200", info: "border-blue-900 bg-blue-950/50 text-blue-100" }[tone];
  return <div role={tone === "bad" ? "alert" : "status"} className={cx("rounded-md border px-3 py-2", style)}>{children}</div>;
}

export function OsIcon({ os, className }: { os: OS; className?: string }) {
  const Icon = { windows: FaWindows, macos: FaApple, linux: FaLinux }[os];
  return <Icon className={className} aria-hidden />;
}
export function Logo({ size = 24, className }: { size?: number; className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/logo.svg" width={size} height={size} alt="" className={className} />;
}
export function Avatar({ name, size = 30 }: { name: string; size?: number }) {
  const initials = name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
  return <span aria-hidden className="grid shrink-0 place-items-center rounded-full bg-linear-to-br from-indigo-500 to-blue-600 font-semibold text-white" style={{ width: size, height: size, fontSize: size * 0.38 }}>{initials}</span>;
}
export const Spinner = ({ label = "Loading" }: { label?: string }) => <div className="flex items-center justify-center gap-2 p-10 text-dim"><LoaderCircle size={18} className="animate-spin" />{label}</div>;
export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return <div className="flex flex-col items-center gap-2 px-6 py-12 text-center"><Icon size={30} className="text-slate-500" /><p className="font-medium">{title}</p>{children && <div className="max-w-md text-dim">{children}</div>}</div>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} onMouseDown={(e) => e.target === ref.current && ref.current.close()}
      className={cx("m-auto w-[calc(100vw-2rem)] rounded-xl border border-line bg-panel p-0 text-ink shadow-2xl", wide ? "max-w-2xl" : "max-w-md")}>
      <div className="p-5">
        <div className="mb-4 flex items-center justify-between"><h2 className="text-base font-semibold">{title}</h2><IconButton icon={X} label="Close" onClick={() => ref.current?.close()} /></div>
        {children}
      </div>
    </dialog>
  );
}

export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md">
      <table className="w-full min-w-160 text-left">
        <thead><tr className="bg-panel-2 text-xs text-slate-300">{head.map((h, i) => <th key={i} scope="col" className="px-3 py-2.5 font-semibold">{h}</th>)}</tr></thead>
        <tbody className="[&>tr]:border-b [&>tr]:border-line/70 [&_td]:px-3 [&_td]:py-2.5">{children}</tbody>
      </table>
      {empty}
    </div>
  );
}

// Toasts and confirmations -----------------------------------------------------------------------

interface Notice { id: number; text: string; tone: "ok" | "bad" }
interface Ask { title: string; body: ReactNode; confirm: string; danger?: boolean; resolve: (yes: boolean) => void }
const FeedbackContext = createContext<{ toast: (text: string, tone?: "ok" | "bad") => void; confirm: (ask: Omit<Ask, "resolve">) => Promise<boolean> }>(null!);
export const useFeedback = () => useContext(FeedbackContext);

export function FeedbackProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const toast = useCallback((text: string, tone: "ok" | "bad" = "ok") => {
    const id = Math.random();
    setNotices((n) => [...n.slice(-3), { id, text, tone }]);
    setTimeout(() => setNotices((n) => n.filter((x) => x.id !== id)), tone === "bad" ? 8000 : 4500);
  }, []);
  const confirm = useCallback((a: Omit<Ask, "resolve">) => new Promise<boolean>((resolve) => setAsk({ ...a, resolve })), []);
  const answer = (yes: boolean) => {
    ask?.resolve(yes);
    setAsk(null);
  };
  const [value] = useState({ toast, confirm });
  return (
    <FeedbackContext.Provider value={value}>
      {children}
      {ask && (
        <Modal title={ask.title} onClose={() => answer(false)}>
          <div className="text-dim">{ask.body}</div>
          <div className="mt-5 flex justify-end gap-2"><Button onClick={() => answer(false)}>Cancel</Button><Button variant={ask.danger ? "danger" : "primary"} onClick={() => answer(true)}>{ask.confirm}</Button></div>
        </Modal>
      )}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2">
        {notices.map((n) => (
          <div key={n.id} className="flex items-start gap-2.5 rounded-lg border border-line bg-panel-2 px-3.5 py-2.5 whitespace-pre-line shadow-xl">
            {n.tone === "ok" ? <CircleCheck size={17} className="mt-0.5 shrink-0 text-ok" /> : <TriangleAlert size={17} className="mt-0.5 shrink-0 text-bad" />}<span className="min-w-0 break-words">{n.text}</span>
          </div>
        ))}
      </div>
    </FeedbackContext.Provider>
  );
}

/** A submit handler with its own busy and error state. */
export function useSubmit(run: (data: FormData, form: HTMLFormElement) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError("");
    try {
      await run(new FormData(form), form);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, onSubmit };
}
