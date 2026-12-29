// Use the first quiet sample, never the last loud one. A delay between samples
// must not shorten the four seconds the speaker still has to finish a thought.
export function recordingTimer(start: number) {
  let heard = false;
  let loudest = 0;
  let quietAt: number | undefined;
  return {
    keepTalking() {
      quietAt = undefined;
    },
    sample(now: number, level: number) {
      loudest = Math.max(loudest, level);
      // A soft voice is measured against itself, so it doesn't count as silence.
      if (level > (heard ? Math.min(0.025, Math.max(0.008, loudest / 4)) : 0.015)) {
        heard = true;
        quietAt = undefined;
      } else if (heard) {
        quietAt ??= now;
      }
      const quiet = quietAt == null ? 0 : (now - quietAt) / 4000;
      const seconds = Math.floor((now - start) / 1000);
      return { seconds, level, quiet, stop: quiet >= 1 || seconds >= 240 };
    },
  };
}
