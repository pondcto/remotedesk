/** Isometric laptop, monitor and phone joined by live links. Each plane is a flat drawing under one matrix. */
const UP_RIGHT = "matrix(.866 -.5 0 1";
const DOWN_RIGHT = "matrix(.866 .5 0 1";
const FLOOR = "matrix(.866 .5 -.866 .5";

function Desktop({ w, h }: { w: number; h: number }) {
  return (
    <g>
      <rect width={w} height={h} fill="url(#sky)" />
      <circle cx={w * 0.62} cy={h * 0.8} r={h * 0.62} fill="url(#sun)" />
      {[0, 1, 2, 3, 4].map((i) => <path key={i} d={`M${w * 0.62} ${h * 0.8}L${w * (0.05 + i * 0.26)} 0H${w * (0.13 + i * 0.26)}Z`} fill="#bfdbfe" opacity=".12" />)}
      {[0, 1, 2, 3].map((i) => <rect key={i} x={8} y={10 + i * 18} width={9} height={9} rx={2} fill={["#60a5fa", "#34d399", "#fbbf24", "#e2e8f0"][i]} />)}
      <rect x={w * 0.34} y={h * 0.2} width={w * 0.44} height={h * 0.44} rx={4} fill="#0f172a" opacity=".82" />
      <rect x={w * 0.34} y={h * 0.2} width={w * 0.44} height={9} rx={4} fill="#334155" />
      {[0.5, 0.75, 0.38, 0.62].map((l, i) => <rect key={i} x={w * 0.37} y={h * 0.2 + 18 + i * 9} width={w * 0.36 * l} height={3} rx={1.5} fill={i % 2 ? "#a5b4fc" : "#64748b"} />)}
      <rect x={w * 0.24} y={h - 14} width={w * 0.52} height={11} rx={4} fill="#0f172a" opacity=".6" />
      {[0, 1, 2, 3, 4, 5].map((i) => <rect key={i} x={w * 0.27 + i * w * 0.08} y={h - 11.5} width={6} height={6} rx={1.5} fill={["#60a5fa", "#f87171", "#fbbf24", "#34d399", "#c084fc", "#38bdf8"][i]} />)}
    </g>
  );
}

const LINKS = ["M268 250 L330 214 Q340 208 340 198 V186 L392 156", "M330 352 L402 310 Q412 304 424 310 L520 366 Q532 373 520 382 L470 412", "M300 432 L362 468"];

export function HeroArt() {
  return (
    <svg viewBox="0 0 620 560" role="img" aria-label="A laptop, a desktop computer and a phone connected to each other" className="h-auto w-full">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#1d4ed8" /><stop offset=".6" stopColor="#1e40af" /><stop offset="1" stopColor="#6d28d9" /></linearGradient>
        <radialGradient id="sun"><stop stopColor="#e0f2fe" /><stop offset=".35" stopColor="#38bdf8" stopOpacity=".75" /><stop offset="1" stopColor="#38bdf8" stopOpacity="0" /></radialGradient>
        <radialGradient id="glow"><stop stopColor="#1d4ed8" stopOpacity=".38" /><stop offset="1" stopColor="#1d4ed8" stopOpacity="0" /></radialGradient>
        <linearGradient id="metal" x1="0" y1="0" x2="0" y2="1"><stop stopColor="#f1f5f9" /><stop offset="1" stopColor="#94a3b8" /></linearGradient>
        <filter id="blur"><feGaussianBlur stdDeviation="4" /></filter>
      </defs>
      <circle cx="320" cy="290" r="280" fill="url(#glow)" />

      <g fill="none" strokeLinecap="round">
        {LINKS.map((d) => <g key={d}><path d={d} stroke="#38bdf8" strokeWidth="5" opacity=".35" filter="url(#blur)" /><path d={d} stroke="#1e6fb8" strokeWidth="2" /><path d={d} stroke="#a5f3fc" strokeWidth="2.4" strokeDasharray="10 74" className="[animation:flow_3.2s_linear_infinite]" /></g>)}
      </g>
      <style>{"@keyframes flow{to{stroke-dashoffset:-168}}"}</style>

      {/* Monitor */}
      <g>
        <ellipse cx="478" cy="352" rx="70" ry="26" fill="#020617" opacity=".45" filter="url(#blur)" />
        <path d="M424 336l52-30 60 34-52 30z" fill="#e2e8f0" /><path d="M424 336v8l60 34v-8zM484 370v8l52-30v-8z" fill="#94a3b8" />
        <path d="M462 290l34 20v32l-34-20z" fill="#cbd5e1" />
        <path d="M382 62l12-7 218 126v170l-12 7z" fill="#64748b" />
        <g transform={`${DOWN_RIGHT} 382 62)`}>
          <rect width="252" height="170" rx="8" fill="url(#metal)" /><rect x="7" y="7" width="238" height="136" rx="4" fill="#020617" />
          <svg x="10" y="10" width="232" height="130"><Desktop w={232} h={130} /></svg>
        </g>
      </g>

      {/* Laptop */}
      <g>
        <ellipse cx="222" cy="424" rx="170" ry="46" fill="#020617" opacity=".5" filter="url(#blur)" />
        <g transform={`${FLOOR} 200 262)`}><rect y="6" x="6" width="150" height="222" rx="10" fill="#64748b" /></g>
        <g transform={`${FLOOR} 200 254)`}>
          <rect width="150" height="222" rx="10" fill="#e2e8f0" />
          {Array.from({ length: 5 }, (_, r) => Array.from({ length: 13 }, (_, c) => <rect key={`${r}-${c}`} x={16 + r * 14} y={12 + c * 15.4} width="11.5" height="12.6" rx="2" fill="#334155" />))}
          <rect x="96" y="68" width="42" height="86" rx="4" fill="#cbd5e1" />
        </g>
        <g transform={`${UP_RIGHT} 8 221)`}>
          <rect x="3" width="222" height="146" rx="8" fill="#475569" /><rect width="222" height="146" rx="8" fill="url(#metal)" /><rect x="5" y="5" width="212" height="136" rx="5" fill="#020617" />
          <svg x="8" y="8" width="206" height="130"><Desktop w={206} h={130} /></svg>
        </g>
      </g>

      {/* Phone */}
      <g>
        <ellipse cx="424" cy="488" rx="80" ry="28" fill="#020617" opacity=".5" filter="url(#blur)" />
        <g transform={`${FLOOR} 456 408)`}><rect x="6" y="6" width="76" height="140" rx="13" fill="#64748b" /></g>
        <g transform={`${FLOOR} 456 402)`}><rect width="76" height="140" rx="13" fill="#e2e8f0" /><rect x="4" y="4" width="68" height="132" rx="10" fill="#020617" /><g transform="translate(70 7) rotate(90)"><svg width="126" height="64"><Desktop w={126} h={64} /></svg></g></g>
      </g>
    </svg>
  );
}
