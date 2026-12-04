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

// Keep selection and central objects readable. Try the preferred side first,
// then the opposite side and small vertical offsets; suppress low-priority
// labels if no valid rectangle fits. Their original marker stays clickable.
export function placeMarkerLabels(candidates: readonly LabelCandidate[], width: number, height: number) {
  const placed = new Map<string, Rect>();
  const ordered = [...candidates].sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  for (const candidate of ordered) {
    const { x, y, width: w, height: h } = candidate;
    if (w <= 0 || h <= 0 || w + 12 > width || h + 12 > height) continue;
    const sides = candidate.preferLeft ? [-1, 1] : [1, -1];
    const offsets = [0, -h - 5, h + 5, -2 * (h + 5), 2 * (h + 5)];
    let found = false;
    for (const dy of offsets) {
      for (const side of sides) {
        const left = Math.max(6, Math.min(width - w - 6, x + (side < 0 ? -w - 13 : 13)));
        const top = Math.max(6, Math.min(height - h - 6, y + dy - h / 2));
        const box = { left, top, right: left + w, bottom: top + h };
        if ([...placed.values()].some(other => overlaps(box, other))) continue;
        if (ordered.some(other => other.id !== candidate.id && other.priority >= candidate.priority
          && overlaps(box, { left: other.x - 4, top: other.y - 4, right: other.x + 4, bottom: other.y + 4 }))) continue;
        placed.set(candidate.id, box);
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
    element.style.visibility = rect ? 'visible' : 'hidden';
    if (!rect) continue;
    element.style.left = `${rect.left - x + anchorOffset}px`;
    element.style.right = 'auto';
    element.style.top = `${rect.top - y + anchorOffset}px`;
    element.style.transform = 'none';
  }
}
