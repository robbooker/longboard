type Rect = { left: number; top: number; width: number; height: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

// Coordinates are relative to the layout viewport, even when the keyboard pans the visual viewport.
export function tourPlacement(view: Rect, width: number, contentHeight: number, box?: Rect) {
  const x = view.left + 10, y = view.top + 10;
  const right = view.left + view.width - 10, bottom = view.top + view.height - 10;
  const gap = 14;
  let height = Math.min(contentHeight, bottom - y);
  if (!box) return { left: (x + right - width) / 2, top: (y + bottom - height) / 2, height };

  const end = box.left + box.width, base = box.top + box.height;
  const top = clamp(box.top + (box.height - height) / 2, y, bottom - height);
  if (right - end >= width + gap) return { left: end + gap, top, height };
  if (box.left - x >= width + gap) return { left: box.left - gap - width, top, height };

  const left = clamp(box.left + (box.width - width) / 2, x, right - width);
  const above = box.top - y > bottom - base;
  const available = (above ? box.top - y : bottom - base) - gap;
  height = Math.max(0, Math.min(height, available));
  return { left, top: clamp(above ? box.top - gap - height : base + gap, y, bottom - height), height };
}
