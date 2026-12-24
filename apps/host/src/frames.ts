/** Messages between the host app and its helper process: a length, a kind, then JSON or raw file data. */
export const JSON_FRAME = 0;
export const FILE_FRAME = 1;
const HEADER = 5;
const LIMIT = 32 * 1024 * 1024;

export function frame(kind: number, payload: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(HEADER + payload.length);
  out.writeUInt32LE(payload.length, 0);
  out[4] = kind;
  out.set(payload, HEADER);
  return out;
}
export const jsonFrame = (message: object): Buffer => frame(JSON_FRAME, Buffer.from(JSON.stringify(message)));

export class FrameReader {
  #parts: Buffer[] = [];
  #size = 0;
  #on: (kind: number, payload: Buffer) => void;
  constructor(on: (kind: number, payload: Buffer) => void) {
    this.#on = on;
  }
  push(data: Buffer): void {
    this.#parts.push(data);
    this.#size += data.length;
    while (this.#size >= HEADER) {
      const all = this.#parts.length === 1 ? this.#parts[0]! : Buffer.concat(this.#parts);
      this.#parts = [all];
      const length = all.readUInt32LE(0);
      if (length > LIMIT) throw new Error("Helper message too long");
      if (all.length < HEADER + length) return;
      this.#parts = [all.subarray(HEADER + length)];
      this.#size = this.#parts[0]!.length;
      this.#on(all[4]!, all.subarray(HEADER, HEADER + length));
    }
  }
}
