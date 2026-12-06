import { DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, PlaneGeometry, ShaderMaterial, Vector2, Vector3, type Camera } from 'three';
import { gasDeckShader, planetProxyVertexShader } from './planet-shaders';

export interface GasDeckInstance {
  center: Vector3;
  radius: number;
  scaleHeight: number;
}

// Opaque gas-deck masks need only five per-instance floats. Their colored,
// transparent atmospheres retain independent optical materials and ordering.
export function createGasDeckBatch() {
  const template = new PlaneGeometry(2, 2);
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', template.getAttribute('position'));
  geometry.setIndex(template.index);
  geometry.instanceCount = 0;
  const material = new ShaderMaterial({
    defines: { PLANET_PROXY: 1, PLANET_DECK_BATCH: 1 },
    uniforms: {
      perspective: { value: true },
      planetViewportSize: { value: new Vector2(1, 1) },
      planetProjection: { value: new Matrix4() },
      planetInverseProjection: { value: new Matrix4() },
    },
    vertexShader: planetProxyVertexShader,
    fragmentShader: gasDeckShader,
  });
  const mesh = new Mesh(geometry, material);
  mesh.visible = false;
  mesh.frustumCulled = false;
  let capacity = 0;
  let count = 0;
  function reserve(next: number) {
    if (capacity >= next) return;
    geometry.dispose();
    capacity = Math.max(next, 2 * capacity, 2);
    geometry.setAttribute('deckCenterRadius', new InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(DynamicDrawUsage));
    geometry.setAttribute('deckScaleHeight', new InstancedBufferAttribute(new Float32Array(capacity), 1).setUsage(DynamicDrawUsage));
    count = 0;
  }
  return {
    mesh,
    get count() { return mesh.visible ? count : 0; },
    update(instances: readonly GasDeckInstance[], camera: Camera, viewport: Vector2, perspective: boolean) {
      mesh.visible = instances.length >= 2;
      if (!mesh.visible) return false;
      reserve(instances.length);
      const centers = geometry.getAttribute('deckCenterRadius') as InstancedBufferAttribute;
      const heights = geometry.getAttribute('deckScaleHeight') as InstancedBufferAttribute;
      let changed = count !== instances.length;
      for (let i = 0; i < instances.length; i++) {
        const { center, radius, scaleHeight } = instances[i];
        const x = Math.fround(center.x), y = Math.fround(center.y), z = Math.fround(center.z);
        const r = Math.fround(radius), h = Math.fround(scaleHeight);
        if (centers.getX(i) !== x || centers.getY(i) !== y || centers.getZ(i) !== z
          || centers.getW(i) !== r || heights.getX(i) !== h) changed = true;
        centers.setXYZW(i, x, y, z, r);
        heights.setX(i, h);
      }
      count = instances.length;
      geometry.instanceCount = count;
      if (changed) for (const a of [centers, heights]) {
        a.clearUpdateRanges();
        a.addUpdateRange(0, count * a.itemSize);
        a.needsUpdate = true;
      }
      material.uniforms.perspective.value = perspective;
      material.uniforms.planetViewportSize.value.copy(viewport);
      material.uniforms.planetProjection.value.copy(camera.projectionMatrix);
      material.uniforms.planetInverseProjection.value.copy(camera.projectionMatrixInverse);
      return true;
    },
    releaseGraphics() {
      geometry.dispose();
      material.dispose();
      mesh.visible = false;
      count = 0;
    },
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      template.dispose();
      material.dispose();
    },
  };
}
