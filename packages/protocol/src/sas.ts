/**
 * Short authentication string: the six digits shown on both screens.
 *
 * Both sides hash the two DTLS certificate fingerprints with a nonce from each side. The host
 * commits to its nonce before it sees the controller's, so a server that swaps in its own
 * certificates cannot search for values that make the codes match; it gets one guess in a million.
 */

const encoder = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", encoder.encode(text));
}

export function randomNonce(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
}

export async function commitment(sessionId: string, fingerprint: string, nonce: string): Promise<string> {
  return hex(await sha256(`rm-commit|${sessionId}|${fingerprint}|${nonce}`));
}

export async function securityCode(input: {
  sessionId: string;
  hostFingerprint: string; hostNonce: string;
  controllerFingerprint: string; controllerNonce: string;
}): Promise<string> {
  const digest = await sha256([
    "rm-sas", input.sessionId, input.hostFingerprint, input.hostNonce,
    input.controllerFingerprint, input.controllerNonce,
  ].join("|"));
  const n = new DataView(digest).getBigUint64(0) % 1_000_000n;
  return n.toString().padStart(6, "0");
}

/** Every sha-256 fingerprint in an SDP, normalised. Peers reject SDP whose set isn't exactly the agreed one. */
export function sdpFingerprints(sdp: string): string[] {
  const found = [...sdp.matchAll(/^a=fingerprint:(\S+) (\S+)\s*$/gim)].map((m) => `${m[1]!.toLowerCase()} ${m[2]!.toUpperCase()}`);
  return [...new Set(found)];
}

export function sdpMatchesFingerprint(sdp: string, fingerprint: string): boolean {
  const found = sdpFingerprints(sdp);
  return found.length === 1 && found[0] === `sha-256 ${fingerprint}`;
}
