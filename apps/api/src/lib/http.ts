import type { z } from "zod";

export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const notFound = (what: string) => new AppError(404, "not_found", `${what} not found.`);
export const badRequest = (message: string, code = "bad_request") => new AppError(400, code, message);

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw badRequest(issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message, "invalid");
}

/** Counts events per key in a fixed window. In memory, which matches the single-process design. */
export class Limiter {
  #hits = new Map<string, { count: number; resetAt: number }>();
  #max: number;
  #windowMs: number;

  constructor(max: number, windowMs: number) {
    this.#max = max;
    this.#windowMs = windowMs;
    setInterval(() => {
      const now = Date.now();
      for (const [key, hit] of this.#hits) if (hit.resetAt <= now) this.#hits.delete(key);
    }, windowMs).unref();
  }

  blocked(key: string): boolean {
    const hit = this.#hits.get(key);
    return !!hit && hit.resetAt > Date.now() && hit.count >= this.#max;
  }
  add(key: string): void {
    const now = Date.now();
    const hit = this.#hits.get(key);
    if (hit && hit.resetAt > now) hit.count++;
    else this.#hits.set(key, { count: 1, resetAt: now + this.#windowMs });
  }
  clear(key: string): void {
    this.#hits.delete(key);
  }
  /** Throws once the limit is reached; otherwise counts this call. */
  consume(key: string): void {
    this.check(key);
    this.add(key);
  }
  check(key: string): void {
    if (this.blocked(key)) throw new AppError(429, "rate_limited", "Too many attempts. Please wait a few minutes and try again.");
  }
}
