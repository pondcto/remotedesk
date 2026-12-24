import { createHmac, randomBytes } from "node:crypto";
import { safeEqual } from "./crypto.ts";

/** RFC 6238 with the parameters every authenticator app supports: SHA-1, 6 digits, 30 seconds. */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP = 30;

export function newTotpSecret(): string {
  let bits = 0, value = 0, out = "";
  for (const byte of randomBytes(20)) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  return out;
}

function decode(secret: string): Buffer {
  const out: number[] = [];
  let bits = 0, value = 0;
  for (const c of secret) {
    value = (value << 5) | ALPHABET.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
    value &= (1 << bits) - 1;
  }
  return Buffer.from(out);
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / STEP);

export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", decode(secret)).update(counter).digest();
  const offset = mac[19]! & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** Returns the matched step, or null. Allows one step of clock drift and refuses steps already used. */
export function verifyTotp(secret: string, code: string, lastStep: number, now = Date.now()): number | null {
  const step = currentStep(now);
  for (const candidate of [step, step - 1, step + 1]) {
    if (candidate > lastStep && safeEqual(totpAt(secret, candidate), code)) return candidate;
  }
  return null;
}

export const otpauthUrl = (secret: string, username: string) =>
  `otpauth://totp/${encodeURIComponent(`RemoteMorrow:${username}`)}?secret=${secret}&issuer=RemoteMorrow`;
