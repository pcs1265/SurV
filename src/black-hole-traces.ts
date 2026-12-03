import { DataTexture, FloatType, LinearFilter, RedFormat, WebGLRenderer } from 'three';

export const traceWidth = 192;
const step = .071;

function radialAcceleration(u: number) {
  return 1.5 * u * u - u;
}

function traceExit(startU: number, impact: number) {
  const angularSpeed = impact * startU * Math.sqrt(1 - startU);
  // This impact parameter has no inward ray from the observer.
  if (angularSpeed > 1) return -1;

  let u = startU;
  let velocity = Math.sqrt(1 - angularSpeed * angularSpeed) / impact;
  // Match the shader's integration for rays outside the disk.
  const stepSquared = step * step;
  for (let index = 0; index < 328; index++) {
    const startForce = radialAcceleration(u);
    const middleForce = radialAcceleration(u + .5 * step * velocity + .125 * stepSquared * startForce);
    const endForce = radialAcceleration(u + step * velocity + .5 * stepSquared * middleForce);
    const nextU = u + step * velocity + stepSquared * (startForce + 2 * middleForce) / 6;
    if (nextU <= 0) return step * (index + u / (u - nextU));
    if (nextU >= 1) break;
    velocity += step * (startForce + 4 * middleForce + endForce) / 6;
    u = nextU;
  }
  return -1;
}

export function createBlackHoleTraces(renderer: WebGLRenderer) {
  if (!renderer.extensions.has('OES_texture_float_linear')) return;
  const data = new Float32Array(traceWidth);
  const texture = new DataTexture(data, traceWidth, 1, RedFormat, FloatType);
  texture.minFilter = texture.magFilter = LinearFilter;
  let lastDistance = 0;
  let lastOuterImpact = 0;

  return {
    texture,
    update(distance: number, firstImpact: number, outerImpact: number) {
      if (Math.abs(distance - lastDistance) <= 1e-6 * distance && outerImpact === lastOuterImpact) return;
      const startU = 1 / distance;
      for (let column = 0; column < traceWidth; column++) {
        const impact = firstImpact + column * (outerImpact - firstImpact) / (traceWidth - 1);
        data[column] = traceExit(startU, impact);
      }
      texture.needsUpdate = true;
      lastDistance = distance;
      lastOuterImpact = outerImpact;
    },
    dispose() { texture.dispose(); },
  };
}
