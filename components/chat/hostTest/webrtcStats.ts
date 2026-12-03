import { computeBitrateBps, computeDeltaAverageMs } from "@/lib/hostTest";
import type { InboundTrackStat, OutboundTrackStat } from "./types";

type RawStat = Record<string, unknown>;

const num = (stat: RawStat, key: string): number | undefined => {
  const val = stat[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
};

const str = (stat: RawStat, key: string): string | undefined => {
  const val = stat[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
};

export type PrevOutboundSample = {
  timestampMs: number;
  bytesSent?: number;
  totalEncodeTime?: number;
  framesEncoded?: number;
};

export type PrevInboundSample = {
  timestampMs: number;
  bytesReceived?: number;
  jitterBufferDelay?: number;
  jitterBufferEmittedCount?: number;
};

function buildLookupMaps(report: RTCStatsReport) {
  const codecs = new Map<string, string>();
  const remoteInboundById = new Map<string, RawStat>();
  const remoteInboundBySsrc = new Map<number, RawStat>();
  let availableOutgoingBitrateBps: number | null = null;
  let connectionRttMs: number | null = null;

  report.forEach((raw) => {
    const stat = raw as unknown as RawStat;
    const type = str(stat, "type");
    if (type === "codec") {
      const id = str(stat, "id");
      const mimeType = str(stat, "mimeType");
      if (id && mimeType) codecs.set(id, mimeType);
    } else if (type === "remote-inbound-rtp") {
      const id = str(stat, "id");
      if (id) remoteInboundById.set(id, stat);
      const ssrc = num(stat, "ssrc");
      if (ssrc !== undefined) remoteInboundBySsrc.set(ssrc, stat);
    } else if (type === "candidate-pair") {
      const state = str(stat, "state");
      const nominated = stat.nominated === true;
      if (state === "succeeded" && (nominated || availableOutgoingBitrateBps === null)) {
        const aob = num(stat, "availableOutgoingBitrate");
        if (aob !== undefined) availableOutgoingBitrateBps = aob;
        const rtt = num(stat, "currentRoundTripTime");
        if (rtt !== undefined) connectionRttMs = rtt * 1000;
      }
    }
  });

  return { codecs, remoteInboundById, remoteInboundBySsrc, availableOutgoingBitrateBps, connectionRttMs };
}

/**
 * Extracts connection-level publisher stats (availableOutgoingBitrate and active RTT)
 * from the publisher RTCPeerConnection's stats report.
 */
export function parseConnectionStats(report: RTCStatsReport | undefined): {
  availableOutgoingBitrateBps: number | null;
  connectionRttMs: number | null;
} {
  if (!report) return { availableOutgoingBitrateBps: null, connectionRttMs: null };
  const { availableOutgoingBitrateBps, connectionRttMs } = buildLookupMaps(report);
  return { availableOutgoingBitrateBps, connectionRttMs };
}

/**
 * Parses all outbound-rtp streams (including individual simulcast rid layers) from a
 * LocalTrack's RTCStatsReport, updating `prevMap` in place for delta calculations.
 */
export function parseOutboundTrackStats(
  report: RTCStatsReport,
  meta: { trackSid: string; trackName: string; source: string; kind: "video" | "audio" },
  prevMap: Map<string, PrevOutboundSample>,
  fallbackRttMs: number | null,
): OutboundTrackStat[] {
  const { codecs, remoteInboundById, remoteInboundBySsrc, connectionRttMs } = buildLookupMaps(report);
  const rows: OutboundTrackStat[] = [];

  report.forEach((raw) => {
    const stat = raw as unknown as RawStat;
    if (str(stat, "type") !== "outbound-rtp") return;
    const kind = str(stat, "kind") ?? str(stat, "mediaType");
    if (kind !== meta.kind) return;

    const rid = str(stat, "rid") ?? null;
    const ssrc = num(stat, "ssrc");
    const key = `${meta.trackSid}:${rid ?? ssrc ?? "0"}`;
    const timestampMs = num(stat, "timestamp") ?? Date.now();
    const bytesSent = num(stat, "bytesSent");
    const totalEncodeTime = num(stat, "totalEncodeTime");
    const framesEncoded = num(stat, "framesEncoded");

    const prev = prevMap.get(key);
    const bitrateBps = computeBitrateBps(prev?.bytesSent, bytesSent, prev?.timestampMs, timestampMs);
    const avgEncodeMs = computeDeltaAverageMs(
      prev?.totalEncodeTime,
      totalEncodeTime,
      prev?.framesEncoded,
      framesEncoded,
    );

    prevMap.set(key, { timestampMs, bytesSent, totalEncodeTime, framesEncoded });

    const codecId = str(stat, "codecId");
    const codec = codecId ? (codecs.get(codecId) ?? null) : null;

    const remoteId = str(stat, "remoteId");
    const remote =
      (remoteId ? remoteInboundById.get(remoteId) : undefined) ??
      (ssrc !== undefined ? remoteInboundBySsrc.get(ssrc) : undefined);
    const remoteRttSec = remote ? num(remote, "roundTripTime") : undefined;
    const rttMs =
      remoteRttSec !== undefined ? remoteRttSec * 1000 : (connectionRttMs ?? fallbackRttMs);

    rows.push({
      key,
      trackSid: meta.trackSid,
      trackName: meta.trackName,
      source: meta.source,
      kind: meta.kind,
      rid,
      codec,
      encoderImplementation: str(stat, "encoderImplementation") ?? null,
      width: num(stat, "frameWidth") ?? null,
      height: num(stat, "frameHeight") ?? null,
      fps: num(stat, "framesPerSecond") ?? null,
      bitrateBps,
      qualityLimitationReason: str(stat, "qualityLimitationReason") ?? null,
      avgEncodeMs,
      nackCount: num(stat, "nackCount") ?? null,
      pliCount: num(stat, "pliCount") ?? null,
      retransmittedPacketsSent: num(stat, "retransmittedPacketsSent") ?? null,
      rttMs,
    });
  });

  // Sort simulcast layers predictably (highest resolution or rid f > h > q)
  rows.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (a.rid ?? "").localeCompare(b.rid ?? ""));
  return rows;
}

/**
 * Parses an inbound-rtp stream from a RemoteTrack's RTCStatsReport, updating `prevMap` in place.
 */
export function parseInboundTrackStats(
  report: RTCStatsReport,
  meta: {
    trackSid: string;
    trackName: string;
    source: string;
    kind: "video" | "audio";
    participantIdentity: string;
  },
  prevMap: Map<string, PrevInboundSample>,
): InboundTrackStat | null {
  const { codecs } = buildLookupMaps(report);
  let match: RawStat | null = null;

  report.forEach((raw) => {
    const stat = raw as unknown as RawStat;
    if (str(stat, "type") !== "inbound-rtp") return;
    const kind = str(stat, "kind") ?? str(stat, "mediaType");
    if (kind === meta.kind) match = stat;
  });

  if (!match) return null;
  const stat: RawStat = match;
  const key = meta.trackSid;
  const timestampMs = num(stat, "timestamp") ?? Date.now();
  const bytesReceived = num(stat, "bytesReceived");
  const jitterBufferDelay = num(stat, "jitterBufferDelay");
  const jitterBufferEmittedCount = num(stat, "jitterBufferEmittedCount");

  const prev = prevMap.get(key);
  const bitrateBps = computeBitrateBps(prev?.bytesReceived, bytesReceived, prev?.timestampMs, timestampMs);
  const jitterBufferDelayMs = computeDeltaAverageMs(
    prev?.jitterBufferDelay,
    jitterBufferDelay,
    prev?.jitterBufferEmittedCount,
    jitterBufferEmittedCount,
  );

  prevMap.set(key, {
    timestampMs,
    bytesReceived,
    jitterBufferDelay,
    jitterBufferEmittedCount,
  });

  const codecId = str(stat, "codecId");
  const codec = codecId ? (codecs.get(codecId) ?? null) : null;

  return {
    key,
    trackSid: meta.trackSid,
    trackName: meta.trackName,
    source: meta.source,
    kind: meta.kind,
    participantIdentity: meta.participantIdentity,
    codec,
    decoderImplementation: str(stat, "decoderImplementation") ?? null,
    width: num(stat, "frameWidth") ?? null,
    height: num(stat, "frameHeight") ?? null,
    fps: num(stat, "framesPerSecond") ?? null,
    bitrateBps,
    packetsLost: num(stat, "packetsLost") ?? null,
    jitterBufferDelayMs,
    framesDropped: num(stat, "framesDropped") ?? null,
    freezeCount: num(stat, "freezeCount") ?? null,
    totalFreezesDurationSec: num(stat, "totalFreezesDuration") ?? null,
  };
}
