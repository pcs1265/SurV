import { DataTexture, FloatType, LinearFilter, WebGLRenderer } from 'three';
import { criticalImpact } from './black-hole';

export const traceWidth = 192;
export const traceSamples = 160;
export const traceAngleLimit = 8;
const angleInterval = traceAngleLimit / (traceSamples - 1);

export function createBlackHoleTraces(renderer: WebGLRenderer) {
  if (!renderer.extensions.has('OES_texture_float_linear')) return;
  const data = new Float32Array(traceWidth * (traceSamples + 1) * 4);
  const texture = new DataTexture(data, traceWidth, traceSamples + 1, undefined, FloatType);
  texture.minFilter = texture.magFilter = LinearFilter;
  let lastDistance = 0, lastImpact = 0;

  return {
    texture,
    update(distance: number, maxImpact: number) {
      if (Math.abs(distance - lastDistance) <= 1e-6 * distance && maxImpact === lastImpact) return;
      const startU = 1 / distance;
      const gravity = Math.sqrt(1 - startU);
      for (let column = 0; column < traceWidth; column++) {
        const impact = Math.max(.001, column * maxImpact / (traceWidth - 1));
        const angularSpeed = Math.min(1, impact * gravity / distance);
        let velocity = Math.sqrt(1 - angularSpeed * angularSpeed) * startU * gravity / angularSpeed;
        let u = startU, angle = 0, exitAngle = -1;
        const ring = Math.max(0, Math.min(1, (Math.abs(impact - criticalImpact) - .15) / 1.95));
        const step = .024 + (.071 - .024) * ring * ring * (3 - 2 * ring);
        let row = 0;
        while (row < traceSamples && u > 0 && u < 1) {
          const halfVelocity = velocity + .5 * step * (1.5 * u * u - u);
          const nextU = u + step * halfVelocity;
          const nextVelocity = halfVelocity + .5 * step * (1.5 * nextU * nextU - nextU);
          const end = angle + step;
          while (row < traceSamples && row * angleInterval <= end) {
            const fraction = (row * angleInterval - angle) / step;
            const offset = (row++ * traceWidth + column) * 4;
            data[offset] = u + (nextU - u) * fraction;
            data[offset + 1] = velocity + (nextVelocity - velocity) * fraction;
          }
          if (nextU <= 0) exitAngle = angle + step * u / (u - nextU);
          angle = end;
          u = nextU;
          velocity = nextVelocity;
        }
        while (row < traceSamples) {
          const offset = (row++ * traceWidth + column) * 4;
          data[offset] = u >= 1 ? 1 : 0;
          data[offset + 1] = 0;
        }
        data[(traceSamples * traceWidth + column) * 4] = exitAngle;
      }
      texture.needsUpdate = true;
      lastDistance = distance;
      lastImpact = maxImpact;
    },
    dispose() { texture.dispose(); },
  };
}
