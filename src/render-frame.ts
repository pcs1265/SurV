import { Frustum, Matrix3, Matrix4, Vector2, type Camera, type Vector3 } from 'three';
import { smoothStep } from './camera-motion';
import { fitGalaxyFrame, type GalaxyFrame } from './galaxy-camera';
import { sampleScaleFlight } from './scale-flight';
import type { SpaceCamera, Vec3 } from './space-scene';
import type { GraphicsQualityOptions, GraphicsSettings } from './graphics-settings';

const atmosphereDetails = { low: .55, medium: .82, high: 1 };
const galaxyVolumeBudgets = {
  low: { overview: 220_000, local: 110_000 },
  medium: { overview: 330_000, local: 220_000 },
  high: { overview: 1_100_000, local: 220_000 },
};

// One scratch record per renderer. Only consumed synchronously, never retained
// by a capture, worker or UI callback. Camera snapshots have independent lives.
export class RenderFrame {
  timeMs = 0;
  hours = 0;
  progress = 0;
  revision = 0;
  overview?: GalaxyFrame;
  flight?: ReturnType<typeof sampleScaleFlight>;
  view?: SpaceCamera;
  drawSystem = false;
  galaxyWeight = 0;
  volumeBudget = 0;
  atmosphereDetail = 1;
  cloudDetail = true;
  bloom = true;
  multisample = false;

  resolve(timeMs: number, progress: number, width: number, height: number, galaxy?: GalaxyFrame,
    local?: { camera: SpaceCamera; hours: number }, origin?: Vec3) {
    this.timeMs = timeMs;
    this.hours = local?.hours ?? 0;
    this.progress = progress;
    this.overview = progress !== 1 && galaxy
      ? (galaxy.width === width && galaxy.height === height ? galaxy : fitGalaxyFrame(galaxy, width, height))
      : undefined;
    this.flight = this.overview && progress > 0 && local && origin
      ? sampleScaleFlight(this.overview, origin, local.camera, progress) : undefined;
    this.view = progress === 0 ? undefined : this.flight?.view ?? local?.camera;
    this.drawSystem = !!this.view && (this.flight?.drawSystem ?? true);
    this.galaxyWeight = 1 - smoothStep(Math.min(1, progress * 2));
  }

  configure(quality: GraphicsQualityOptions, revision: number, multisampleAvailable: boolean) {
    this.revision = revision;
    this.volumeBudget = galaxyVolumeBudgets[quality.galaxyVolume][this.progress === 0 ? 'overview' : 'local'];
    this.atmosphereDetail = atmosphereDetails[quality.atmosphere];
    this.cloudDetail = quality.cloudDetail;
    this.bloom = quality.bloom;
    this.multisample = this.drawSystem && quality.multisample && multisampleAvailable;
  }

  get meteringCenter() {
    return this.progress === 0 ? this.overview?.center
      : this.view?.projection === 'perspective' ? this.view.center : undefined;
  }
}

// The camera owns projection/inverse projection. Cache only derived values.
// Geometry uses drawing-buffer pixels, while DOM markers remain in CSS pixels.
export class FrameProjection {
  readonly frustum = new Frustum();
  readonly cameraToWorld = new Matrix3();
  readonly viewport = new Vector2();
  private readonly worldToCamera = new Matrix3();
  private readonly clip = new Matrix4();
  perspective = false;
  focalPixels = 0;

  prepare(camera: Camera) {
    this.perspective = camera.projectionMatrix.elements[15] === 0;
    this.cameraToWorld.setFromMatrix4(camera.matrixWorld);
    this.worldToCamera.setFromMatrix4(camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  }

  resize(camera: Camera, width: number, height: number) {
    this.viewport.set(width, height);
    this.focalPixels = height * camera.projectionMatrix.elements[5] * .5;
  }

  radiusPixels(radius: number, depth: number) {
    return this.focalPixels * radius / (this.perspective ? Math.max(depth, radius) : 1);
  }

  // Subtract in JS double precision before rotation and Float32 uniform upload.
  toView(camera: Camera, position: Vector3, out: Vector3) {
    return out.subVectors(position, camera.position).applyMatrix3(this.worldToCamera);
  }
}

export function canUsePlanetProxy(pixels: number, radius: number, depth: number, near: number, far: number) {
  // The analytic rectangle must stay entirely inside the clip interval,
  // including Float32 rounding of its centre and the projection coefficients.
  const guard = Math.max(Math.abs(depth), radius) * 2 ** -21;
  return pixels < 24 && depth - radius > near + guard && depth + radius < far - guard;
}

// Grid and pre-exposure are checked after device limits and HDR adaptation.
// Bloom and telemetry alone never invalidate physical radiance.
export function captureChange(previous: GraphicsSettings, next: GraphicsSettings) {
  const a = previous.quality, b = next.quality;
  if (previous.exposureMode !== next.exposureMode || a.galaxyVolume !== b.galaxyVolume) return 'both';
  if (a.atmosphere !== b.atmosphere || a.cloudDetail !== b.cloudDetail || a.multisample !== b.multisample) return 'local';
  return 'none';
}
