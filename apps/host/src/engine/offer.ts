/** In kilobits per second: as far as the search for the connection's real speed may go. What is actually sent has its own limit. */
const SEARCH_UP_TO = 60_000;

/**
 * Prepares the viewer's offer for sending a screen without delay. This changes only what this side does with it.
 *
 * An offer names no speed limit, and Chromium then stops looking for a faster connection at 5 Mbit/s. Scrolling a page takes more,
 * so pictures would queue up for a second and longer, on any connection. With a limit it finds the real speed within a second
 * or two, by short tests that don't disturb slower ones. Sound needs the limit too: both share one connection, and the part that
 * comes last decides.
 */
export function tuneOffer(sdp: string, h264First: boolean): string {
  return sdp.split(/(?=^m=)/m).map((part) => (/^m=(video|audio)/.test(part) ? tunePart(part, h264First) : part)).join("");
}

function tunePart(part: string, h264First: boolean): string {
  const lines = part.split("\r\n");
  const codecs = lines.map((l) => /^a=rtpmap:(\d+) (VP8|VP9|H264|H265|AV1|opus)\//.exec(l)).filter((m) => m !== null).map(([, id, name]) => ({ id: id!, name }));
  const limit = `x-google-max-bitrate=${SEARCH_UP_TO}`;
  for (const { id } of codecs) {
    const at = lines.findIndex((l) => l.startsWith(`a=fmtp:${id} `));
    if (at >= 0) lines[at] += `;${limit}`;
    else lines.splice(lines.findIndex((l) => l.startsWith(`a=rtpmap:${id} `)) + 1, 0, `a=fmtp:${id} ${limit}`);
  }
  const h264 = codecs.filter((c) => c.name === "H264").map((c) => c.id);
  if (h264First && h264.length) {
    // The first codec on this line is the one that gets used.
    const [kind, port, protocol, ...all] = lines[0]!.split(" ");
    lines[0] = [kind, port, protocol, ...h264, ...all.filter((id) => !h264.includes(id))].join(" ");
  }
  return lines.join("\r\n");
}
