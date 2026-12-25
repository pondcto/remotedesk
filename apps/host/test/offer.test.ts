import assert from "node:assert/strict";
import { test } from "node:test";
import { tuneOffer } from "../src/engine/offer.ts";

const OFFER = [
  "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=fingerprint:sha-256 AA:BB",
  "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:0",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97 102 103", "a=mid:1", "a=rtpmap:96 VP8/90000", "a=rtcp-fb:96 nack", "a=rtpmap:97 rtx/90000", "a=fmtp:97 apt=96",
  "a=rtpmap:102 H264/90000", "a=fmtp:102 packetization-mode=1;profile-level-id=42001f", "a=rtpmap:103 rtx/90000", "a=fmtp:103 apt=102",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:2", "a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1", "",
].join("\r\n");

test("every codec gets a speed limit to search up to, and nothing else changes", () => {
  const lines = tuneOffer(OFFER, false).split("\r\n");
  assert.ok(lines.includes("a=fmtp:96 x-google-max-bitrate=60000"), "VP8 has no settings of its own");
  assert.equal(lines[lines.indexOf("a=fmtp:96 x-google-max-bitrate=60000") - 1], "a=rtpmap:96 VP8/90000");
  assert.ok(lines.includes("a=fmtp:102 packetization-mode=1;profile-level-id=42001f;x-google-max-bitrate=60000"));
  assert.ok(lines.includes("a=fmtp:111 minptime=10;useinbandfec=1;x-google-max-bitrate=60000"), "without it, sound undoes the limit for the picture");
  assert.equal(lines.filter((l) => !l.includes("x-google")).join("\r\n"), OFFER.split("\r\n").filter((l) => !/^a=fmtp:(102|111)/.test(l)).join("\r\n"));
});

test("H.264 goes first where a chip encodes it, and only then", () => {
  assert.match(tuneOffer(OFFER, true), /^m=video 9 UDP\/TLS\/RTP\/SAVPF 102 96 97 103\r$/m);
  assert.match(tuneOffer(OFFER, false), /^m=video 9 UDP\/TLS\/RTP\/SAVPF 96 97 102 103\r$/m);
});
