// No "use client" here: server-rendered pages call these too.
export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

const VARIANTS = {
  primary: "bg-brand hover:bg-brand-hi text-white border-transparent",
  blue: "bg-blue hover:bg-blue-hi text-white border-transparent",
  outline: "bg-panel-2/40 hover:bg-panel-2 border-line text-ink",
  danger: "bg-red-600 hover:bg-red-500 text-white border-transparent",
  ghost: "border-transparent hover:bg-panel-2 text-dim hover:text-ink",
};
export type Variant = keyof typeof VARIANTS;

export const buttonClass = (variant: Variant = "outline", size: "sm" | "md" = "md") =>
  cx("inline-flex items-center justify-center gap-2 rounded-md border font-medium whitespace-nowrap transition-colors disabled:opacity-50 disabled:pointer-events-none", size === "sm" ? "px-2.5 py-1 text-xs" : "px-4 py-2", VARIANTS[variant]);
