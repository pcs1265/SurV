export interface LabelCandidate {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  priority: number;
  preferLeft?: boolean;
  callout?: boolean;
}

interface Rect { left: number; top: number; right: number; bottom: number }

function overlaps(a: Rect, b: Rect) {
  return a.left < b.right + 3 && a.right + 3 > b.left
    && a.top < b.bottom + 3 && a.bottom + 3 > b.top;
}

// The same collision test, with a broad-phase screen-space grid for large
// marker sets. Small scenes keep a simple scan to avoid map setup overhead.
class RectIndex<T extends Rect> {
  private readonly cells = new Map<string, T[]>();
  private readonly entries: T[] = [];
  private readonly indexed: boolean;
  constructor(indexed: boolean) { this.indexed = indexed; }

  private visit(rect: Rect, padding: number, visit: (key: string) => boolean) {
    if (![rect.left, rect.right, rect.top, rect.bottom].every(Number.isFinite)) return false;
    const x0 = Math.floor((rect.left - padding) / 64), x1 = Math.floor((rect.right + padding) / 64);
    const y0 = Math.floor((rect.top - padding) / 64), y1 = Math.floor((rect.bottom + padding) / 64);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if (visit(x + ':' + y)) return true;
    }
    return false;
  }

  add(rect: T) {
    if (!this.indexed) { this.entries.push(rect); return; }
    this.visit(rect, 0, key => {
      const bucket = this.cells.get(key);
      if (bucket) bucket.push(rect);
      else this.cells.set(key, [rect]);
      return false;
    });
  }

  some(rect: Rect, accept: (item: T) => boolean) {
    if (!this.indexed) return this.entries.some(item => accept(item) && overlaps(rect, item));
    return this.visit(rect, 3, key => {
      const bucket = this.cells.get(key);
      return bucket?.some(item => accept(item) && overlaps(rect, item)) ?? false;
    });
  }
}

// Keep selection and central objects readable. Try the preferred side first,
// then the opposite side and small vertical offsets; suppress low-priority
// labels if no valid rectangle fits. Their original marker stays clickable.
export function placeMarkerLabels(candidates: readonly LabelCandidate[], width: number, height: number) {
  const placed = new Map<string, Rect>();
  const ordered = [...candidates].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  const indexed = ordered.length >= 24;
  const labelIndex = new RectIndex<Rect>(indexed);
  const markerIndex = new RectIndex<Rect & { id: string; priority: number }>(indexed);
  for (const marker of ordered) {
    markerIndex.add({ left: marker.x - 4, top: marker.y - 4, right: marker.x + 4, bottom: marker.y + 4,
      id: marker.id, priority: marker.priority });
  }
  for (const candidate of ordered) {
    const { x, y, width: w, height: h } = candidate;
    if (w <= 0 || h <= 0 || w + 12 > width || h + 12 > height) continue;
    const sides = candidate.preferLeft ? [-1, 1] : [1, -1];
    const gap = candidate.callout ? 24 : 13;
    const offsets = candidate.callout ? [-h / 2 - 16, -h / 2 - 8, h / 2 + 8, 0]
      : [0, -h - 5, h + 5, -2 * (h + 5), 2 * (h + 5)];
    let found = false;
    for (const dy of offsets) {
      for (const side of sides) {
        const left = Math.max(6, Math.min(width - w - 6, x + (side < 0 ? -w - gap : gap)));
        const top = Math.max(6, Math.min(height - h - 6, y + dy - h / 2));
        const box = { left, top, right: left + w, bottom: top + h };
        if (candidate.callout && (side < 0 ? box.right > x - 8 : box.left < x + 8)) continue;
        if (labelIndex.some(box, () => true)) continue;
        if (markerIndex.some(box, other => other.id !== candidate.id && other.priority >= candidate.priority)) continue;
        placed.set(candidate.id, box);
        labelIndex.add(box);
        found = true;
        break;
      }
      if (found) break;
    }
  }
  return placed;
}

export interface MarkerLabelElement extends Omit<LabelCandidate, 'width' | 'height'> {
  element: HTMLElement;
  anchorOffset?: number;
}

// Measure actual text boxes (including translated names) before writing styles.
// Visibility does not change their layout dimensions on subsequent frames.
export function layoutMarkerLabels(entries: readonly MarkerLabelElement[], width: number, height: number) {
  const placed = placeMarkerLabels(entries.map(entry => ({
    ...entry, width: entry.element.offsetWidth, height: entry.element.offsetHeight,
  })), width, height);
  for (const entry of entries) {
    const { element, x, y, anchorOffset = 0 } = entry;
    const rect = placed.get(entry.id);
    const visibility = rect ? 'visible' : 'hidden';
    if (element.style.visibility !== visibility) element.style.visibility = visibility;
    if (!rect) continue;
    const left = `${rect.left - x + anchorOffset}px`, top = `${rect.top - y + anchorOffset}px`;
    if (element.style.left !== left) element.style.left = left;
    if (element.style.right !== 'auto') element.style.right = 'auto';
    if (element.style.top !== top) element.style.top = top;
    if (element.style.transform !== 'none') element.style.transform = 'none';
    if (entry.callout) {
      const labelOnLeft = rect.right < x;
      const dx = x - (labelOnLeft ? rect.right : rect.left);
      const dy = y - rect.bottom + 1;
      const distance = Math.hypot(dx, dy);
      const markerGap = Math.min(anchorOffset || 5, distance / 2);
      element.style.setProperty('--callout-origin', labelOnLeft ? '100%' : '0%');
      element.style.setProperty('--callout-angle', `${Math.atan2(dy, dx)}rad`);
      element.style.setProperty('--callout-length', `${distance - markerGap}px`);
    }
  }
}
