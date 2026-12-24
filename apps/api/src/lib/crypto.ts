import {
  argon2, createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const argon2Async = promisify(argon2);
// OWASP's minimum recommendation for argon2id: 19 MiB, 2 passes, 1 lane.
const PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 };

export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const tag = await argon2Async("argon2id", { ...PARAMS, message: password.normalize("NFKC"), nonce });
  return `argon2id$${PARAMS.memory}$${PARAMS.passes}$${nonce.toString("base64url")}$${tag.toString("base64url")}`;
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const [scheme, memory, passes, nonce, tag] = stored.split("$");
  if (scheme !== "argon2id" || !memory || !passes || !nonce || !tag) return false;
  const expected = Buffer.from(tag, "base64url");
  const actual = await argon2Async("argon2id", {
    memory: Number(memory), passes: Number(passes), parallelism: PARAMS.parallelism, tagLength: expected.length,
    message: password.normalize("NFKC"), nonce: Buffer.from(nonce, "base64url"),
  });
  return timingSafeEqual(expected, actual);
}

let decoy: Promise<string> | undefined;
/** Spend the same time on unknown accounts as on real ones, so timing doesn't reveal which usernames exist. */
export async function verifyDecoy(password: string): Promise<false> {
  await verifyPassword(await (decoy ??= hashPassword(randomToken())), password);
  return false;
}

export const randomToken = () => randomBytes(32).toString("base64url");
/** For high-entropy tokens only. Short codes go through `Secrets.codeHash`. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const randomDigits = (n: number) => String(randomInt(0, 10 ** n)).padStart(n, "0");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Keys derived from APP_SECRET, one per purpose. */
export class Secrets {
  #encryption: Buffer;
  #codes: Buffer;
  #tickets: Buffer;
  /** For the relay's sign-ins. */
  readonly relay: string;

  constructor(secret: string) {
    const derive = (info: string) => Buffer.from(hkdfSync("sha256", secret, "remotemorrow", info, 32));
    this.#encryption = derive("encryption");
    this.#codes = derive("codes");
    this.#tickets = derive("tickets");
    this.relay = derive("relay").toString("hex");
  }

  /** Six and nine digit codes are trivially reversible from a plain hash, so they are keyed. */
  codeHash(purpose: string, code: string): string {
    return createHmac("sha256", this.#codes).update(`${purpose}|${code}`).digest("hex");
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#encryption, iv);
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
  }

  decrypt(sealed: string): string {
    const buf = Buffer.from(sealed, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", this.#encryption, buf.subarray(0, 12), { authTagLength: 16 });
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
  }

  signTicket(purpose: string, data: object, ttlMs: number): string {
    const body = Buffer.from(JSON.stringify({ ...data, purpose, exp: Date.now() + ttlMs })).toString("base64url");
    return `${body}.${createHmac("sha256", this.#tickets).update(body).digest("base64url")}`;
  }

  readTicket<T>(purpose: string, ticket: string | undefined): T | null {
    const [body, mac] = ticket?.split(".") ?? [];
    if (!body || !mac || !safeEqual(mac, createHmac("sha256", this.#tickets).update(body).digest("base64url"))) return null;
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    return data.purpose === purpose && data.exp > Date.now() ? (data as T) : null;
  }
}
