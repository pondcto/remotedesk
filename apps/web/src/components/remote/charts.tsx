"use client";
import { useId, useState } from "react";
import { cx } from "../ui";

/** Validated for colour-blind separation and contrast on the panel colour. */
export const SERIES = { in: "#3987e5", out: "#d95926" };
interface Series { name: string; color: string; values: (number | null)[] }

const W = 220, H = 46;

export function Sparkline({ series, times, max, format, label }: { series: Series[]; times: number[]; max?: number; format: (v: number) => string; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const id = useId();
  const n = times.length;
  const top = Math.max(max ?? 0, 1, ...(max === undefined ? series.flatMap((s) => s.values.map((v) => v ?? 0)) : [])) * (max === undefined ? 1.15 : 1);
  const x = (i: number) => (n < 2 ? W : (i / (n - 1)) * W);
  const y = (v: number) => H - 1 - (Math.min(v, top) / top) * (H - 4);
  const hover = at !== null && at < n ? at : null;
  return (
    <div className="relative" onPointerLeave={() => setAt(null)} onPointerMove={(e) => {
      const r = e.currentTarget.getBoundingClientRect();
      setAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1)))));
    }}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-14 w-full" role="img" aria-label={`${label}, last ${Math.round((n * 2) / 60) || "few seconds"}${n >= 30 ? " minutes" : ""}. ${series.map((s) => `${s.name} now ${format(s.values.at(-1) ?? 0)}`).join(", ")}`}>
        <line x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} stroke="#475569" vectorEffect="non-scaling-stroke" />
        {series.map((s, k) => {
          const points = s.values.map((v, i) => `${x(i).toFixed(1)} ${y(v ?? 0).toFixed(1)}`);
          if (points.length < 2) return null;
          return <g key={s.name}>{k === 0 && <><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop stopColor={s.color} stopOpacity=".38" /><stop offset="1" stopColor={s.color} stopOpacity=".04" /></linearGradient><path d={`M${points.join("L")}L${W} ${H}L0 ${H}Z`} fill={`url(#${id})`} /></>}<path d={`M${points.join("L")}`} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" /></g>;
        })}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={H} stroke="#94a3b8" vectorEffect="non-scaling-stroke" />}
      </svg>
      {hover !== null && (
        <div className={cx("pointer-events-none absolute bottom-full z-10 mb-1 rounded-md border border-line bg-page px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg", hover > n / 2 ? "right-0" : "left-0")}>
          {series.map((s) => <div key={s.name} className="flex items-center gap-2"><span className="h-0.5 w-3" style={{ background: s.color }} /><b className="font-semibold">{format(s.values[hover] ?? 0)}</b><span className="text-dim">{s.name}</span></div>)}
          <div className="text-dim">{Math.round((times[n - 1]! - times[hover]!) / 1000)}s ago</div>
        </div>
      )}
    </div>
  );
}
export const Legend = ({ series }: { series: Series[] }) => <div className="mt-1.5 flex gap-3 text-xs text-dim">{series.map((s) => <span key={s.name} className="flex items-center gap-1.5"><span className="h-0.5 w-3" style={{ background: s.color }} />{s.name}</span>)}</div>;
