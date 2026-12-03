import {
  HOST_TEST_CLOCK_CANVAS_HEIGHT,
  HOST_TEST_CLOCK_CANVAS_WIDTH,
  HOST_TEST_CLOCK_CELL_WIDTH,
  HOST_TEST_CLOCK_STRIP_HEIGHT,
  HOST_TEST_CLOCK_STRIP_X,
  HOST_TEST_CLOCK_STRIP_Y,
  HOST_TEST_CLOCK_TOTAL_CELLS,
  decodeClockLumas,
  encodeClockBits,
  formatWallClockMs,
} from "@/lib/hostTest";
import type { HostVideoCodec } from "./types";

const ALL_CODECS: readonly HostVideoCodec[] = ["vp8", "h264", "vp9", "av1"];

/**
 * Lists the video codecs supported for sending by this browser, via RTCRtpSender.getCapabilities.
 * Falls back to ["vp8", "h264"] if the API is unavailable.
 */
export function detectSupportedVideoCodecs(): HostVideoCodec[] {
  if (typeof RTCRtpSender === "undefined" || typeof RTCRtpSender.getCapabilities !== "function") {
    return ["vp8", "h264"];
  }
  const caps = RTCRtpSender.getCapabilities("video");
  if (!caps?.codecs?.length) return ["vp8", "h264"];
  const mimes = new Set(caps.codecs.map((c) => c.mimeType.toLowerCase()));
  const supported = ALL_CODECS.filter((codec) => mimes.has(`video/${codec}`));
  return supported.length ? supported : ["vp8"];
}

/**
 * Draws a single 320x180 coded clock frame onto the given 2D canvas context:
 * - Top half: 48 black/white blocks (4 guard + 40 timestamp bits + 4 guard) on mid-gray quiet zone.
 * - Bottom half: crisp readable wall-clock HH:MM:SS.mmm and raw epoch ms.
 */
export function drawClockFrame(ctx: CanvasRenderingContext2D, nowMs: number): void {
  const w = HOST_TEST_CLOCK_CANVAS_WIDTH;
  const h = HOST_TEST_CLOCK_CANVAS_HEIGHT;

  // Mid-gray backdrop makes both pure white (1) and pure black (0) guard cells unambiguous.
  ctx.fillStyle = "#404040";
  ctx.fillRect(0, 0, w, h);

  const bits = encodeClockBits(nowMs);
  if (bits) {
    for (let i = 0; i < bits.length; i++) {
      ctx.fillStyle = bits[i] === 1 ? "#ffffff" : "#000000";
      ctx.fillRect(
        HOST_TEST_CLOCK_STRIP_X + i * HOST_TEST_CLOCK_CELL_WIDTH,
        HOST_TEST_CLOCK_STRIP_Y,
        HOST_TEST_CLOCK_CELL_WIDTH,
        HOST_TEST_CLOCK_STRIP_HEIGHT,
      );
    }
  }

  // Readable time band underneath the barcode strip.
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 106, w, h - 106);

  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 28px monospace";
  ctx.fillText(formatWallClockMs(nowMs), w / 2, 134);

  ctx.fillStyle = "#b0b0b0";
  ctx.font = "14px monospace";
  ctx.fillText(String(Math.round(nowMs)), w / 2, 162);
}

/**
 * Samples the 48 cells from a video element displaying the coded clock track and decodes the
 * sender's epoch ms timestamp. Returns null when the video has no frame yet or guards do not match.
 */
export function decodeClockFromVideo(
  video: HTMLVideoElement,
  scratchCanvas: HTMLCanvasElement,
  scratchCtx: CanvasRenderingContext2D,
): number | null {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return null;

  const w = HOST_TEST_CLOCK_CANVAS_WIDTH;
  const h = HOST_TEST_CLOCK_CANVAS_HEIGHT;
  if (scratchCanvas.width !== w) scratchCanvas.width = w;
  if (scratchCanvas.height !== h) scratchCanvas.height = h;

  scratchCtx.drawImage(video, 0, 0, w, h);

  // Read only the central band of the strip (height 20px centered vertically in the 72px strip).
  const sampleY = HOST_TEST_CLOCK_STRIP_Y + Math.floor((HOST_TEST_CLOCK_STRIP_HEIGHT - 20) / 2);
  const sampleH = 20;
  const stripW = HOST_TEST_CLOCK_TOTAL_CELLS * HOST_TEST_CLOCK_CELL_WIDTH;
  const imageData = scratchCtx.getImageData(HOST_TEST_CLOCK_STRIP_X, sampleY, stripW, sampleH);
  const data = imageData.data;

  const lumas: number[] = new Array(HOST_TEST_CLOCK_TOTAL_CELLS);
  // For each 6px-wide cell, average the center 2 columns (offsets 2 and 3) across all 20 rows.
  for (let cell = 0; cell < HOST_TEST_CLOCK_TOTAL_CELLS; cell++) {
    const baseCol = cell * HOST_TEST_CLOCK_CELL_WIDTH;
    let sum = 0;
    let count = 0;
    for (let row = 0; row < sampleH; row++) {
      for (let dx = 2; dx <= 3; dx++) {
        const idx = (row * stripW + baseCol + dx) * 4;
        sum += 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
        count++;
      }
    }
    lumas[cell] = sum / count;
  }

  return decodeClockLumas(lumas);
}
