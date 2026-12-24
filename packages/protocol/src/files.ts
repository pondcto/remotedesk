/** Binary frame on the `files` channel: u32 transfer id, f64 offset, then the bytes. */
export const FILE_HEADER = 12;
export const FILE_CHUNK = 64 * 1024 - FILE_HEADER;
/** Sender stops this far ahead of the last acknowledged offset, so a slow disk can't exhaust memory. */
export const FILE_WINDOW = 8 * 1024 * 1024;
export const FILE_ACK_EVERY = 1024 * 1024;

export function encodeChunk(id: number, offset: number, data: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(FILE_HEADER + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, id);
  view.setFloat64(4, offset);
  out.set(data, FILE_HEADER);
  return out.buffer;
}

export function decodeChunk(frame: ArrayBuffer): { id: number; offset: number; data: Uint8Array } | null {
  if (frame.byteLength < FILE_HEADER) return null;
  const view = new DataView(frame);
  return { id: view.getUint32(0), offset: view.getFloat64(4), data: new Uint8Array(frame, FILE_HEADER) };
}
