// Written out here, so the sounds need nothing from the areas that play them.
export type ChatSound = "chime" | "pulse" | "requests" | "replies" | "mentions" | "assistant" | "status" | "room" | "price" | "scanner" | "live";

// Frequency ratio, relative level and fraction of the note's decay.
const wood = [[1, 1, 1], [2.01, .25, .55], [4.08, .14, .24]];
const glass = [[1, 1, 1], [2.72, .18, .66], [4.16, .1, .42]];
const soft = [[1, 1, 1], [2, .22, .8], [3, .08, .55]];

export function playChatSound(audio: AudioContext, kind: ChatSound | null) {
  if (!kind || audio.state !== "running") return false;
  const now = audio.currentTime;
  function note(hz: number, offset: number, length: number, level: number, partials: number[][], attack = .009) {
    const start = now + offset;
    for (const [ratio, weight, decay] of partials) {
      const end = start + attack + (length - attack) * decay;
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      tone.frequency.setValueAtTime(hz * ratio, start);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(level * weight, start + attack);
      gain.gain.exponentialRampToValueAtTime(level * weight * .005, end - .008);
      gain.gain.linearRampToValueAtTime(0, end);
      tone.connect(gain);
      gain.connect(audio.destination);
      tone.onended = () => {
        tone.disconnect();
        gain.disconnect();
      };
      tone.start(start);
      tone.stop(end);
    }
  }

  switch (kind) {
    case "chime":
    case "pulse":
    case "mentions":
    case "replies": {
      const low = kind === "pulse" ? 440 : 660;
      const high = low * 4 / 3;
      const falling = kind === "mentions" || kind === "replies";
      note(falling ? high : low, 0, .36, .065, wood);
      note(falling ? low : high, kind === "pulse" ? .12 : .18, .44, .06, wood);
      break;
    }
    case "room":
      note(784, 0, .84, .052, glass);
      note(1176, .06, .72, .035, glass);
      break;
    case "requests":
      note(740, 0, .78, .064, glass);
      break;
    case "assistant":
      note(523, 0, .41, .064, soft);
      note(659, .21, .47, .056, soft);
      break;
    case "status":
      note(698, 0, .39, .06, glass);
      note(523, .22, .54, .056, glass);
      break;
    case "scanner":
      note(988, 0, .3, .064, wood);
      note(988, .15, .4, .06, wood);
      break;
    case "price":
      for (const offset of [0, .69]) {
        note(659, offset, .29, .05, glass);
        note(831, offset + .17, .29, .05, glass);
        note(988, offset + .34, .45, .054, glass);
      }
      break;
    case "live":
      for (const hz of [392, 588, 784]) note(hz, 0, .86, .03, soft, .14);
      break;
  }
  return true;
}
