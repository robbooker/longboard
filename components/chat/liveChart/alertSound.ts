import { playChatSound } from "@/lib/chatSounds";
// Only a window that actually started the sound can silence the others.
export function alertSound() {
  let audio: AudioContext | undefined;
  const played = new Set<string>();
  const pending = new Set<string>();
  function ring(id: string) {
    const ctx = audio, key = "liveChart.rang." + id;
    if (!pending.has(id) || !ctx || ctx.state !== "running" || played.has(id)) return;
    try { if (localStorage.getItem(key)) return; } catch { /* Sound still works without storage. */ }
    if (!playChatSound(ctx, "price")) return;
    played.add(id);
    try { localStorage.setItem(key, String(Date.now())); } catch { /* Once here. */ }
  }
  function play() {
    if (audio?.state !== "running") return;
    for (const id of pending) {
      if (played.has(id)) continue;
      if (navigator.locks) void navigator.locks.request("chart-alert-" + id, () => ring(id)).catch(() => ring(id));
      else ring(id);
    }
  }
  async function unlock() {
    try {
      audio ??= new AudioContext();
      if (audio.state !== "running") await audio.resume();
      play();
    } catch { /* A later press can try again. */ }
  }
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
  return {
    update(ids: string[]) {
      pending.clear();
      ids.forEach((id) => pending.add(id));
      play();
    },
    stop() {
      pending.clear();
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      void audio?.close();
    },
  };
}
