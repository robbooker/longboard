// Use the first quiet sample, never the last loud one. A delay between samples
// must not shorten the four seconds the speaker still has to finish a thought.
export function recordingTimer(start: number) {
  let heard = false;
  let quietAt: number | undefined;
  return {
    keepTalking() {
      quietAt = undefined;
    },
    sample(now: number, level: number) {
      if (level > 0.025) {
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
