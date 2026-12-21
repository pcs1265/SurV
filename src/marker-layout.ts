export interface LabelCandidate {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  priority: number;
  preferLeft?: boolean;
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

// Place persistent labels before temporary labels. Try both sides and small
// vertical offsets; hide labels with no available space and keep their markers clickable.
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
    const offsets = [-h / 2 - 16, -h / 2 - 8, h / 2 + 8, 0];
    let found = false;
    for (const dy of offsets) {
      for (const side of sides) {
        const left = Math.max(6, Math.min(width - w - 6, x + (side < 0 ? -w - 24 : 24)));
        const top = Math.max(6, Math.min(height - h - 6, y + dy - h / 2));
        const box = { left, top, right: left + w, bottom: top + h };
        if (side < 0 ? box.right > x - 8 : box.left < x + 8) continue;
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

// Marker callouts have intrinsic, position-independent dimensions. A weak
// cache avoids forcing layout after camera-driven style writes every frame.
// Re-measure on text/class, viewport, scale or font changes.
interface MarkerMeasure {
  text: string | null;
  className: string;
  stageWidth: number;
  stageHeight: number;
  scale: number;
  fontRevision: number;
  width: number;
  height: number;
}
const markerMeasures = new WeakMap<HTMLElement, MarkerMeasure>();
let fontRevision = 0;
if (typeof document !== 'undefined') {
  document.fonts?.addEventListener('loadingdone', () => { fontRevision++; });
  document.fonts?.addEventListener('loadingerror', () => { fontRevision++; });
}

export function measureMarker(element: HTMLElement, stageWidth: number, stageHeight: number) {
  const text = element.textContent, className = element.className;
  const scale = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  const cached = markerMeasures.get(element);
  const fontReady = typeof document === 'undefined' || document.fonts?.status !== 'loading';
  if (fontReady && cached && cached.text === text && cached.className === className
    && cached.stageWidth === stageWidth && cached.stageHeight === stageHeight
    && cached.scale === scale && cached.fontRevision === fontRevision) return cached;
  const measured = { text, className, stageWidth, stageHeight, scale, fontRevision,
    width: element.offsetWidth, height: element.offsetHeight };
  if (fontReady && measured.width > 0 && measured.height > 0) markerMeasures.set(element, measured);
  return measured;
}

export function layoutMarkerLabels(entries: readonly MarkerLabelElement[], width: number, height: number) {
  const placed = placeMarkerLabels(entries.map(entry => {
    const measured = measureMarker(entry.element, width, height);
    return { ...entry, width: measured.width, height: measured.height };
  }), width, height);
  for (const entry of entries) {
    const { element, x, y, anchorOffset = 0 } = entry;
    const rect = placed.get(entry.id);
    const visibility = rect ? 'visible' : 'hidden';
    if (element.style.visibility !== visibility) element.style.visibility = visibility;
    if (!rect) continue;
    const left = `${rect.left - x + anchorOffset}px`, top = `${rect.top - y + anchorOffset}px`;
    if (element.style.left !== left) element.style.left = left;
    if (element.style.top !== top) element.style.top = top;
    const labelOnLeft = rect.right < x;
    const dx = x - (labelOnLeft ? rect.right : rect.left);
    const dy = y - rect.bottom + 1;
    const distance = Math.hypot(dx, dy);
    const markerGap = Math.min(anchorOffset || 5, distance / 2);
    const setStyle = (name: string, value: string) => {
      if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    };
    setStyle('--callout-origin', labelOnLeft ? '100%' : '0%');
    setStyle('--callout-angle', `${Math.atan2(dy, dx)}rad`);
    setStyle('--callout-length', `${distance - markerGap}px`);
  }
}
