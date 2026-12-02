import { linearToDisplay } from './hdr-color';
import { galaxyScale, type GalaxyFrame } from './galaxy-camera';
import { distantStars, dust } from './galaxy-visuals';
import { catalogSkyPoints } from './galactic-structure';
import type { Vec3 } from './space-scene';

const background: Vec3 = [.0028, .0037, .011];
const blue: Vec3 = [.26, .42, .83];
const purple: Vec3 = [.67, .44, .88];
const gold: Vec3 = [1, .74, .48];
const distant: Vec3 = [.43, .54, .76];
const displayLookup = Uint8ClampedArray.from({ length: 4096 }, (_, index) => {
  const color = Array<number>(3).fill(index / 4095);
  linearToDisplay(color);
  return color[0] * 255;
});

const stars = [...distantStars, ...catalogSkyPoints];

export function createGalaxyFallback(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d');
  if (!context) return;
  let radiance = new Float32Array();
  let columnDistance = new Float32Array();
  let image: ImageData | undefined;
  const display = [0, 0, 0];

  return {
    draw(
      frame: GalaxyFrame, project: (point: Vec3) => { x: number; y: number } | undefined,
    ) {
      const { width, height } = frame;
      const center = project([0, 0, 0]);
      const scale = center ? galaxyScale(frame, [0, 0, 0]) : 0;
      const flattening = Math.max(.18, Math.abs(frame.forward[1]));
      const density = Math.min(1, Math.sqrt(350_000 / (width * height)));
      const w = Math.max(1, Math.round(width * density)), h = Math.max(1, Math.round(height * density));
      if (!image || image.width !== w || image.height !== h) {
        canvas.width = w;
        canvas.height = h;
        image = context.createImageData(w, h);
        radiance = new Float32Array(w * h * 3);
        columnDistance = new Float32Array(w);
        for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
      }
      const radius = Math.max(1, 24000 * scale * density);
      const coreX = (center?.x ?? -width) * density, coreY = (center?.y ?? -height) * density;
      for (let x = 0; x < w; x++) columnDistance[x] = ((x - coreX) / radius) ** 2;
      for (let y = 0; y < h; y++) {
        const dy = ((y - coreY) / (radius * flattening)) ** 2;
        for (let x = 0; x < w; x++) {
          const radiusSquared = columnDistance[x] + dy;
          const haze = radiusSquared < 3 ? Math.exp(-radiusSquared * 3.8) : 0;
          const core = radiusSquared < 3 ? Math.exp(-Math.sqrt(radiusSquared) * 5.9) : 0;
          const index = (y * w + x) * 3;
          radiance[index] = background[0] + haze * .018 + core * .135;
          radiance[index + 1] = background[1] + haze * .025 + core * .075;
          radiance[index + 2] = background[2] + haze * .058 + core * .032;
        }
      }

      function splat(x: number, y: number, size: number, color: Vec3, light: number) {
        x *= density;
        y *= density;
        const radius = Math.max(.7, (size + .75) * density / 2);
        const left = Math.max(0, Math.floor(x - radius)), right = Math.min(w - 1, Math.ceil(x + radius));
        const top = Math.max(0, Math.floor(y - radius)), bottom = Math.min(h - 1, Math.ceil(y + radius));
        const radiusSquared = radius * radius;
        for (let row = top; row <= bottom; row++) {
          const offset = (row - y) ** 2;
          for (let column = left; column <= right; column++) {
            const weight = Math.max(0, 1 - (offset + (column - x) ** 2) / radiusSquared);
            if (!weight) continue;
            const index = (row * w + column) * 3;
            for (let channel = 0; channel < 3; channel++) radiance[index + channel] += weight * light * color[channel];
          }
        }
      }
      for (const star of stars) {
        const point = project(star.position);
        if (point) splat(point.x, point.y, star.size, distant, star.tone * .78);
      }
      for (const star of dust) {
        const point = project(star.position);
        if (!point) continue;
        const color = star.central ? gold : star.tone < .76 ? blue : purple;
        const light = star.central ? .13 + star.tone * .56 + 1.9 * Math.max(0, (star.tone - .975) / .025)
          : .10 + star.tone * .39;
        splat(point.x, point.y, star.size, color, light);
      }

      for (let source = 0, pixel = 0; source < radiance.length; source += 3, pixel += 4) {
        const peak = Math.max(radiance[source], radiance[source + 1], radiance[source + 2]);
        if (peak > .65) {
          for (let channel = 0; channel < 3; channel++) display[channel] = radiance[source + channel];
          linearToDisplay(display);
          for (let channel = 0; channel < 3; channel++) image.data[pixel + channel] = display[channel] * 255;
        } else {
          for (let channel = 0; channel < 3; channel++) image.data[pixel + channel] = displayLookup[Math.round(radiance[source + channel] * 4095)];
        }
      }
      context.putImageData(image, 0, 0);
    },
  };
}
