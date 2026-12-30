/** Lightweight latency instrumentation for the remote desktop pipeline.
 *  Measures capture→encode→network→decode→render and input→execute timings. */

export interface PerfSample {
  /** Pipeline stage name. */
  stage: string;
  /** Duration in milliseconds. */
  ms: number;
  /** When this sample was taken (monotonic ms). */
  at: number;
}

export interface PerfSnapshot {
  /** Sliding-window averages per stage. */
  averages: Record<string, number>;
  /** Sliding-window p95 per stage. */
  p95: Record<string, number>;
  /** Sliding-window min per stage. */
  min: Record<string, number>;
  /** Sliding-window max per stage. */
  max: Record<string, number>;
  /** Total samples collected. */
  totalSamples: number;
}

const WINDOW = 120;

export class PerfTracker {
  #samples = new Map<string, number[]>();
  #total = 0;

  mark(stage: string, ms: number): void {
    let arr = this.#samples.get(stage);
    if (!arr) { arr = []; this.#samples.set(stage, arr); }
    if (arr.length >= WINDOW) arr.shift();
    arr.push(ms);
    this.#total++;
  }

  snapshot(): PerfSnapshot {
    const averages: Record<string, number> = {};
    const p95: Record<string, number> = {};
    const min: Record<string, number> = {};
    const max: Record<string, number> = {};
    for (const [stage, arr] of this.#samples) {
      if (!arr.length) continue;
      const sorted = [...arr].sort((a, b) => a - b);
      const sum = sorted.reduce((a, b) => a + b, 0);
      averages[stage] = Math.round((sum / sorted.length) * 100) / 100;
      p95[stage] = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
      min[stage] = sorted[0]!;
      max[stage] = sorted[sorted.length - 1]!;
    }
    return { averages, p95, min, max, totalSamples: this.#total };
  }

  reset(): void {
    this.#samples.clear();
    this.#total = 0;
  }
}

/** Singleton for host-side instrumentation. */
export const hostPerf = new PerfTracker();

/** Singleton for client-side instrumentation. */
export const clientPerf = new PerfTracker();

/** Measures a sync function and records it. */
export function measure<T>(tracker: PerfTracker, stage: string, fn: () => T): T {
  const start = performance.now();
  const result = fn();
  tracker.mark(stage, performance.now() - start);
  return result;
}

/** Measures an async function and records it. */
export async function measureAsync<T>(tracker: PerfTracker, stage: string, fn: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const result = await fn();
  tracker.mark(stage, performance.now() - start);
  return result;
}
