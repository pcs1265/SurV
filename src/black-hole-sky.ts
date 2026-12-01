import {
  Camera, Matrix3, Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, RepeatWrapping,
  Scene, ShaderMaterial, WebGLRenderer, WebGLRenderTarget,
} from 'three';

const screenVertex = /* glsl */ `
  varying vec2 screenPoint;
  void main() {
    screenPoint = position.xy;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const sampleBlackHoleSky = /* glsl */ `
  uniform sampler2D skyMap;
  const float pi = 3.14159265359;

  vec3 skyLight(vec3 direction) {
    float longitude = atan(direction.z, direction.x);
    float latitude = asin(clamp(direction.y, -1.0, 1.0));
    vec3 encoded = texture2D(skyMap, vec2(0.5 + longitude / (2.0 * pi), 0.5 + latitude / pi)).rgb;
    return encoded * encoded;
  }
`;

export function createBlackHoleSky(renderer: WebGLRenderer, scene: Scene, radianceScale: { value: number }) {
  const geometry = new PlaneGeometry(2, 2);
  const texture = new WebGLRenderTarget(2048, 1024, { depthBuffer: false, wrapS: RepeatWrapping });
  const projectionToView = new Matrix4();
  const viewToSky = new Matrix3();
  const perspective = { value: true };
  const backgroundMaterial = new ShaderMaterial({
    uniforms: { skyMap: { value: texture.texture }, projectionToView: { value: projectionToView }, viewToSky: { value: viewToSky }, perspective, radianceScale },
    vertexShader: screenVertex,
    fragmentShader: /* glsl */ `
      ${sampleBlackHoleSky}
      uniform mat4 projectionToView;
      uniform mat3 viewToSky;
      uniform bool perspective;
      uniform float radianceScale;
      varying vec2 screenPoint;

      void main() {
        vec3 ray = perspective ? normalize((projectionToView * vec4(screenPoint, 0.0, 1.0)).xyz) : vec3(0.0, 0.0, -1.0);
        gl_FragColor = vec4(skyLight(viewToSky * ray) * radianceScale, 0.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
  const background = new Mesh(geometry, backgroundMaterial);
  background.frustumCulled = false;
  background.visible = false;
  scene.add(background);

  const bakeMaterial = new ShaderMaterial({
    vertexShader: screenVertex,
    fragmentShader: /* glsl */ `
      varying vec2 screenPoint;
      const float pi = 3.14159265359;

      float hash(vec3 p) {
        p = fract(p * 0.3183099 + vec3(0.13, 0.21, 0.39));
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      float noise(vec3 p) {
        vec3 cell = floor(p);
        vec3 local = smoothstep(vec3(0.0), vec3(1.0), fract(p));
        float a = mix(mix(hash(cell), hash(cell + vec3(1, 0, 0)), local.x),
          mix(hash(cell + vec3(0, 1, 0)), hash(cell + vec3(1, 1, 0)), local.x), local.y);
        float b = mix(mix(hash(cell + vec3(0, 0, 1)), hash(cell + vec3(1, 0, 1)), local.x),
          mix(hash(cell + vec3(0, 1, 1)), hash(cell + vec3(1, 1, 1)), local.x), local.y);
        return mix(a, b, local.z);
      }

      vec3 stars(vec2 uv, vec2 grid, float latitude, float density, float strength) {
        vec2 cell = floor(uv * grid);
        vec3 wrappedCell = vec3(mod(cell.x, grid.x), cell.y, grid.x);
        float kind = hash(wrappedCell);
        vec2 offset = vec2(hash(wrappedCell + 29.0), hash(wrappedCell + 61.0));
        vec2 delta = fract(uv * grid) - mix(vec2(0.26), vec2(0.74), offset);
        delta.x *= max(0.12, cos(latitude));
        float radius = length(delta) / mix(0.023, 0.084, pow(kind, 3.0));
        float glow = exp(-radius * radius) + 0.10 * exp(-radius * 1.3);
        vec3 color = mix(vec3(0.61, 0.74, 1.0), vec3(1.0, 0.77, 0.54), offset.y);
        return step(1.0 - density * max(0.02, cos(latitude)), kind) * color * glow * strength * kind;
      }

      void main() {
        vec2 uv = 0.5 + 0.5 * screenPoint;
        float longitude = pi * screenPoint.x;
        float latitude = 0.5 * pi * screenPoint.y;
        vec3 direction = vec3(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude));
        vec3 galacticNorth = normalize(vec3(-0.28, 0.86, -0.40));
        float plane = dot(direction, galacticNorth);
        float broad = noise(direction * 5.6);
        float clouds = 0.56 * noise(direction * 16.0) + 0.29 * noise(direction * 39.0) + 0.15 * noise(direction * 93.0);
        float band = exp(-abs(plane) * (8.0 + 5.0 * broad));
        float dust = smoothstep(0.25, 0.76, clouds) * exp(-abs(plane - 0.025) * 17.0);
        vec3 haze = mix(vec3(0.09, 0.112, 0.18), vec3(0.18, 0.124, 0.114), broad);
        vec3 sky = vec3(0.025, 0.033, 0.057) + haze * band * (0.24 + 0.79 * clouds) * (1.0 - 0.77 * dust);
        sky += stars(uv, vec2(192.0, 96.0), latitude, 0.21 + 0.21 * band, 0.74);
        sky += stars(uv, vec2(345.0, 173.0), latitude, 0.18 + 0.45 * band, 0.26);
        // Square-root encoding retains faint dust and stars in the compact sky atlas.
        gl_FragColor = vec4(sqrt(sRGBTransferEOTF(vec4(sky, 1.0)).rgb), 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
  const bakeScene = new Scene();
  const bakeCamera = new Camera();
  const bakePlane = new Mesh(geometry, bakeMaterial);
  bakePlane.frustumCulled = false;
  bakeScene.add(bakePlane);
  let baked = false;

  return {
    texture: texture.texture,
    viewToSky,
    update(camera: Camera) {
      if (!baked) {
        const previousTarget = renderer.getRenderTarget();
        renderer.setRenderTarget(texture);
        renderer.render(bakeScene, bakeCamera);
        renderer.setRenderTarget(previousTarget);
        baked = true;
      }
      background.visible = true;
      perspective.value = camera instanceof PerspectiveCamera;
      projectionToView.copy(camera.projectionMatrixInverse);
      viewToSky.setFromMatrix4(camera.matrixWorld);
    },
    invalidate() { baked = false; },
    dispose() {
      background.removeFromParent();
      backgroundMaterial.dispose();
      bakeMaterial.dispose();
      geometry.dispose();
      texture.dispose();
    },
  };
}
