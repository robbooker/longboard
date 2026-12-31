import type { Rgb, Scene } from "./plush";

/** One line of the picture's legend, or a label at the foot: a study with its mark and its number. */
export type Named = { id: string; name: string; value?: string | null; more?: string | null };
type Words = { text: string; color: string; weight?: number; size?: number };
const css = ([r, g, b]: Rgb, alpha = 1) => `rgba(${r},${g},${b},${alpha})`;

/** The words of a note as they are broken into lines on the screen. */
function linesOf(words: Node): { text: string; x: number; y: number; height: number }[] {
  const lines: { text: string; x: number; y: number; height: number }[] = [];
  const range = document.createRange();
  for (const node of words.childNodes) {
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; ) {
      const letter = String.fromCodePoint(text.codePointAt(i)!);
      range.setStart(node, i);
      range.setEnd(node, (i += letter.length));
      const at = range.getClientRects()[0], line = lines[lines.length - 1];
      if (!at || letter === "\n") continue;
      if (line && Math.abs(line.y - at.top) < at.height / 2) line.text += letter;
      else lines.push({ text: letter, x: at.left, y: at.top, height: at.height });
    }
  }
  return lines;
}

/**
 * A picture of the chart as it stands on the screen: the candles, the studies, the drawings and the notes,
 * with a title and a legend where the buttons are. `drawing` is the chart's own canvas.
 */
export function pictureOf(section: HTMLElement, drawing: HTMLCanvasElement, scene: Scene, title: { symbol: string; frame: string; price: string; when: string }, legend: Named[], foot: Named[]): HTMLCanvasElement {
  const box = section.getBoundingClientRect(), { width, height } = box, { colors } = scene;
  const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  const scale = drawing.width / width;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  const unit = scene.fontSize / 11;
  const part = (name: string) => section.querySelector<HTMLElement>(`[data-part="${name}"]`);
  const spot = (element: Element) => { const r = element.getBoundingClientRect(); return { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height }; };
  const room = (name: string) => parseFloat(section.style.getPropertyValue(name)) || 0;
  const font = ({ size = 13, weight = 400 }: Pick<Words, "size" | "weight">) => { ctx.font = `${weight} ${size * unit}px ${scene.font}`; };
  const wide = (words: Words) => { font(words); return ctx.measureText(words.text).width; };
  /** Writes the words one after another from x, and says where they end. */
  const write = (words: Words[], x: number, y: number, gap = 6 * unit) => words.reduce((at, one) => {
    font(one);
    ctx.fillStyle = one.color;
    ctx.fillText(one.text, at, y);
    return at + ctx.measureText(one.text).width + gap;
  }, x) - gap;
  const pill = (x: number, y: number, w: number, h: number, radius: number, fill: string | null, edge?: string, thick = 1) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (edge) { ctx.strokeStyle = edge; ctx.lineWidth = thick; ctx.stroke(); }
  };
  const strong = css(colors.text), soft = css(colors.muted), back = css(colors.back);

  ctx.fillStyle = back;
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(drawing, 0, 0, width, drawing.height / scale);
  const axis = room("--axis");

  // The newest price.
  const bead = part("bead"), price = part("price"), pivot = part("pivot");
  if (bead && !bead.hidden) {
    const { x, y, w, h } = spot(bead), up = bead.dataset.dir === "up", live = section.dataset.state === "live";
    const color = live ? (up ? colors.up : colors.down) : colors.muted, cx = x + w / 2, cy = y + h / 2;
    ctx.beginPath();
    ctx.setLineDash([2, 3]);
    ctx.moveTo(cx + 12, cy);
    ctx.lineTo(width - axis, cy);
    ctx.strokeStyle = css(colors.text, 0.5);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.setLineDash([]);
    pill(cx - 11, cy - 11, 22, 22, 11, css(color, 0.22));
    pill(cx - 6, cy - 6, 12, 12, 6, live && !up ? css(color) : back, css(color), 2.5);
  }
  ctx.textAlign = "center";
  if (pivot && !pivot.hidden) {
    const { x, y, w, h } = spot(pivot), words = [{ text: "Pivot", color: soft, weight: 600, size: 11 }, { text: pivot.lastChild?.textContent ?? "", color: strong, weight: 650, size: 12 }];
    pill(x, y, w, h, h / 2, back, css(colors.text, 0.45));
    ctx.textAlign = "left";
    const length = wide(words[0]) + wide(words[1]) + 6;
    write(words, x + (w - length) / 2, y + h / 2 + 0.5, 6);
    ctx.textAlign = "center";
  }
  if (price && !price.hidden) {
    // Without the time left under it: a picture keeps no time.
    const { x, y, w } = spot(price), h = 22;
    pill(x, y, w, h, h / 2, strong);
    write([{ text: price.firstChild?.textContent ?? "", color: back, weight: 650, size: 12 }], x + w / 2, y + h / 2 + 0.5);
  }
  ctx.textAlign = "left";

  // The notes, where they stand, cut off where the prices and the times begin.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, box.width - (parseFloat(getComputedStyle(section).getPropertyValue("--axis")) || 60), box.height - (parseFloat(getComputedStyle(section).getPropertyValue("--foot")) || 26));
  ctx.clip();
  for (const note of section.querySelectorAll<HTMLElement>("[data-note]")) {
    const { x, y, w, h } = spot(note), look = getComputedStyle(note);
    pill(x + 0.75, y + 0.75, w - 1.5, h - 1.5, 10, back, css(colors.draw), 1.5);
    ctx.font = `${look.fontWeight} ${look.fontSize} ${look.fontFamily}`;
    ctx.fillStyle = strong;
    for (const line of linesOf(note.firstElementChild ?? note)) ctx.fillText(line.text, line.x - box.left, line.y - box.top + line.height / 2 + 0.5);
  }
  ctx.restore();

  /** The study's mark, as it is drawn on the chart. */
  const ink: Record<string, Rgb> = { vwap: colors.vwap, sma: colors.sma, daily: colors.daily, willy: colors.breach, missed: colors.muted, volume: colors.muted };
  const MARK = 16;
  const mark = (id: string, x: number, y: number) => {
    ctx.beginPath();
    ctx.setLineDash(id === "pivot" ? [2, 3] : id === "missed" ? [6, 4] : []);
    ctx.moveTo(x, y);
    ctx.lineTo(x + MARK, y);
    ctx.strokeStyle = css(ink[id] ?? colors.text);
    ctx.lineWidth = id === "vwap" || id === "sma" || id === "daily" ? 3.5 : 2;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const words = ({ name, value, more }: Named): Words[] => [{ text: name, color: soft }, ...(value ? [{ text: value, color: strong, weight: 650 }] : []), ...(more ? [{ text: more, color: soft }] : [])];
  const length = (list: Words[]) => list.reduce((sum, one) => sum + wide(one) + 6 * unit, -6 * unit);

  // The title, then the legend beside it, or under it where there is no room.
  const left = 16, right = width - axis - 12, row = 24 * unit;
  let y = 28;
  let x = write([{ text: title.symbol, color: strong, weight: 750, size: 20 }, { text: title.frame, color: soft, weight: 650, size: 15 }, { text: title.price, color: strong, weight: 680, size: 20 }], left, y, 10 * unit) + 14 * unit;
  const place = (need: number) => {
    if (x > left && x + need > right) { x = left; y += row; }
    const at = x;
    x += need + 16 * unit;
    return at;
  };
  const when = [{ text: title.when, color: soft }, { text: "Booker App", color: soft, weight: 650 }];
  write(when, place(length(when) + 4 * unit), y, 10 * unit);
  for (const one of legend) {
    const list = words(one), at = place(MARK + 6 + length(list));
    mark(one.id, at, y);
    write(list, at + MARK + 6, y);
  }
  // Volume and Free Willy keep their names at the top left of their own parts.
  for (const one of foot) {
    const chip = section.querySelector(`[data-study="${one.id}"]`);
    if (!chip) continue;
    const { x: at, y: top, h } = spot(chip), list = words(one), tall = Math.min(h, 24 * unit), middle = top + h / 2;
    pill(at, middle - tall / 2, MARK + 26 + length(list), tall, tall / 2, css(colors.back, 0.88));
    mark(one.id, at + 10, middle);
    write(list, at + MARK + 16, middle);
  }
  return canvas;
}

/** The picture as a file, which a phone can share and a computer can save or paste. */
export const pngOf = (canvas: HTMLCanvasElement) => new Promise<Blob>((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("no picture"))), "image/png"));
