// Conservative finite-volume transport on a latitude-longitude sphere.
// Tracers store column mass per equal reference area; actual cell areas are
// latitude dependent. Fluxes are first-order upwind with a donor CFL limiter.
export interface CloudTransport {
  area: Float64Array;
  donor: Int32Array;
  receiver: Int32Array;
  fraction: Float64Array;
  received: Float64Array;
  left: Int32Array;
  right: Int32Array;
  lengthOverRadius: Float64Array;
  direction: Uint8Array;
  outgoing: Float64Array;
}

export function updateCloudTransport(t: CloudTransport, east: ArrayLike<number>, north: ArrayLike<number>, dt: number) {
  if (!(dt >= 0) || east.length !== t.area.length || north.length !== t.area.length)
    throw new RangeError('Invalid cloud transport step');
  const { area, donor, receiver, fraction, received, left, right, lengthOverRadius, direction, outgoing } = t;
  outgoing.fill(0);
  received.fill(1);
  for (let e = 0; e < fraction.length; e++) {
    const i = left[e], j = right[e], wind = direction[e] ? north : east;
    const speed = (wind[i] + wind[j]) * .5;
    if (!Number.isFinite(speed)) throw new RangeError('Non-finite wind');
    const from = speed >= 0 ? i : j, to = speed >= 0 ? j : i;
    donor[e] = from; receiver[e] = to;
    const f = Math.abs(speed) * dt * lengthOverRadius[e] / area[from];
    fraction[e] = f; outgoing[from] += f;
  }
  for (let e = 0; e < fraction.length; e++) {
    const i = donor[e], j = receiver[e];
    const f = fraction[e] *= Math.min(1, .80 / Math.max(1e-15, outgoing[i]));
    received[i] -= f;
    received[j] += f * area[i] / area[j];
  }
}

export function makeCloudTransport(width: number, height: number, east: ArrayLike<number>,
  north: ArrayLike<number>, radiusM: number, dt: number): CloudTransport {
  if (!Number.isInteger(width) || width < 3 || !Number.isInteger(height) || height < 3
    || !(radiusM > 0 && dt >= 0) || east.length !== width * height || north.length !== width * height)
    throw new RangeError('Invalid cloud transport grid');
  const count = width * height, dlon = 2 * Math.PI / width, dlat = Math.PI / (height - 1);
  const area = new Float64Array(count);
  const left: number[] = [], right: number[] = [], lengths: number[] = [], direction: number[] = [];
  for (let row = 0; row < height; row++) {
    const latitude = -Math.PI / 2 + row * dlat;
    const cell = Math.sin(Math.min(Math.PI / 2, latitude + dlat / 2)) - Math.sin(Math.max(-Math.PI / 2, latitude - dlat / 2));
    area.fill(cell * dlon, row * width, (row + 1) * width);
    const meridian = Math.min(Math.PI / 2, latitude + dlat / 2) - Math.max(-Math.PI / 2, latitude - dlat / 2);
    for (let col = 0; col < width; col++) {
      const i = row * width + col, j = row * width + (col + 1) % width;
      if (row > 0 && row < height - 1) {
        left.push(i); right.push(j); lengths.push(meridian / radiusM); direction.push(0);
      }
      if (row + 1 < height) {
        left.push(i); right.push(i + width); lengths.push(dlon * Math.cos(latitude + dlat / 2) / radiusM); direction.push(1);
      }
    }
  }
  const edges = left.length;
  const t: CloudTransport = { area, donor: new Int32Array(edges), receiver: new Int32Array(edges),
    fraction: new Float64Array(edges), received: new Float64Array(count), left: Int32Array.from(left),
    right: Int32Array.from(right), lengthOverRadius: Float64Array.from(lengths), direction: Uint8Array.from(direction),
    outgoing: new Float64Array(count) };
  updateCloudTransport(t, east, north, dt);
  return t;
}

export function transportCloudFields(transport: Pick<CloudTransport, 'area' | 'donor' | 'receiver' | 'fraction'>, vapor: Float64Array, condensate: Float64Array, heat: Float64Array,
  outVapor: Float64Array, outCondensate: Float64Array, outHeat: Float64Array) {
  const { area, donor, receiver, fraction } = transport;
  outVapor.set(vapor); outCondensate.set(condensate); outHeat.set(heat);
  for (let e = 0; e < fraction.length; e++) {
    const i = donor[e], j = receiver[e], f = fraction[e], ratio = area[i] / area[j];
    const v = vapor[i] * f, c = condensate[i] * f, h = heat[i] * f;
    outVapor[i] -= v; outVapor[j] += v * ratio;
    outCondensate[i] -= c; outCondensate[j] += c * ratio;
    outHeat[i] -= h; outHeat[j] += h * ratio;
  }
}
