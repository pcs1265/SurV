// Conservative finite-volume transport on a latitude-longitude sphere.
// Tracers store column mass per equal reference area; actual cell areas are
// latitude dependent. Fluxes are first-order upwind with a donor CFL limiter.
export interface CloudTransport {
  area: Float64Array;
  donor: Int32Array;
  receiver: Int32Array;
  fraction: Float64Array;
  received: Float64Array;
}
export function makeCloudTransport(width: number, height: number, east: ArrayLike<number>,
  north: ArrayLike<number>, radiusM: number, dt: number): CloudTransport {
  if (!Number.isInteger(width) || width < 3 || !Number.isInteger(height) || height < 3
    || !(radiusM > 0 && dt >= 0) || east.length !== width * height || north.length !== width * height)
    throw new RangeError('Invalid cloud transport grid');
  const count = width * height, dlon = 2 * Math.PI / width, dlat = Math.PI / (height - 1);
  const area = new Float64Array(count), outgoing = new Float64Array(count);
  const donors: number[] = [], receivers: number[] = [], volumes: number[] = [];
  for (let row = 0; row < height; row++) {
    const latitude = -Math.PI / 2 + row * dlat;
    const cell = Math.sin(Math.min(Math.PI / 2, latitude + dlat / 2)) - Math.sin(Math.max(-Math.PI / 2, latitude - dlat / 2));
    area.fill(cell * dlon, row * width, (row + 1) * width);
  }
  const add = (i: number, j: number, speed: number, faceLength: number) => {
    if (!Number.isFinite(speed)) throw new RangeError('Non-finite wind');
    const donor = speed >= 0 ? i : j, receiver = speed >= 0 ? j : i;
    const fraction = Math.abs(speed) * dt / radiusM * faceLength / area[donor];
    if (!(fraction > 0)) return;
    donors.push(donor); receivers.push(receiver); volumes.push(fraction);
    outgoing[donor] += fraction;
  };
  for (let row = 0; row < height; row++) {
    const latitude = -Math.PI / 2 + row * dlat;
    const meridian = Math.min(Math.PI / 2, latitude + dlat / 2) - Math.max(-Math.PI / 2, latitude - dlat / 2);
    for (let col = 0; col < width; col++) {
      const i = row * width + col, j = row * width + (col + 1) % width;
      // Periodic longitude; at the exact pole all longitudinal cells share
      // the same physical point and no zonal velocity is meaningful.
      if (row > 0 && row < height - 1) add(i, j, (east[i] + east[j]) * .5, meridian);
      if (row + 1 < height) {
        const k = i + width;
        add(i, k, (north[i] + north[k]) * .5, dlon * Math.cos(latitude + dlat / 2));
      }
    }
  }
  const fraction = Float64Array.from(volumes, (value, i) => value * Math.min(1, .80 / outgoing[donors[i]]));
  const received = new Float64Array(count);
  received.fill(1);
  for (let e = 0; e < fraction.length; e++) {
    const i = donors[e], j = receivers[e], f = fraction[e];
    received[i] -= f;
    received[j] += f * area[i] / area[j];
  }
  return { area, donor: Int32Array.from(donors), receiver: Int32Array.from(receivers), fraction, received };
}

export function transportCloudFields(transport: CloudTransport, vapor: Float64Array, condensate: Float64Array, heat: Float64Array,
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
