import { AddEquation, BufferGeometry, Color, CustomBlending, FloatType,
  Mesh, NearestFilter, OneFactor, OrthographicCamera, Points, Scene, ShaderMaterial,
  Uint8BufferAttribute, Vector2, WebGLRenderTarget, type Texture, type WebGLRenderer } from 'three';
import { width, height, bins, binWidth, darkBin, darkLimit, minLogLuminance, maxLogLuminance, highlightNeighbourRange, highlightVoteFloor } from './exposure-model';

// Scatter fractional luminance and highlight votes into two channels of
// the same float target. Half-float accumulation can lose small votes.
export function createGpuExposureHistogram(renderer: WebGLRenderer, source: Texture,
  geometry: BufferGeometry, vertexShader: string) {
  if (!renderer.extensions.has('EXT_color_buffer_float') || !renderer.extensions.has('EXT_float_blend')) return undefined;
  const options = { type: FloatType, depthBuffer: false, stencilBuffer: false,
    minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false };
  const coherence = new WebGLRenderTarget(width, height, options);
  const histogram = new WebGLRenderTarget(bins, 1, options);
  const camera = new OrthographicCamera();
  const grid = /* glsl */ `
    const ivec2 size = ivec2(${width}, ${height});
    bool inside(ivec2 p) { return all(greaterThanEqual(p, ivec2(0))) && all(lessThan(p, size)); }
    float affinity(float a, float b) { float d = (a - b) / 1.5; return exp(-0.5 * d * d); }
    const ivec2 offsets[8] = ivec2[8](ivec2(-1,0), ivec2(1,0), ivec2(0,-1), ivec2(0,1),
      ivec2(-1,-1), ivec2(1,-1), ivec2(-1,1), ivec2(1,1));
  `;
  const first = new ShaderMaterial({
    vertexShader, uniforms: { source: { value: source } },
    depthTest: false, depthWrite: false, toneMapped: false,
    fragmentShader: /* glsl */ `
      uniform highp sampler2D source;
      ${grid}
      vec2 logsAt(ivec2 p) {
        vec4 bytes = floor(texelFetch(source, p, 0) * 255.0 + 0.5);
        vec2 code = bytes.rb * 256.0 + bytes.ga;
        return max(vec2(${darkLimit}), ${minLogLuminance}.0 + ${maxLogLuminance - minLogLuminance}.0 * code / 65535.0);
      }
      void main() {
        ivec2 p = ivec2(gl_FragCoord.xy);
        vec2 here = logsAt(p);
        float sum = 0.0, count = 0.0, peakSupport = 0.0;
        for (int j = 0; j < 8; j++) {
          ivec2 q = p + offsets[j];
          if (inside(q)) {
            vec2 nearValue = logsAt(q);
            sum += affinity(here.x, nearValue.x);
            count += 1.0;
            peakSupport += smoothstep(0.0, 1.0, 1.0 - (here.y - nearValue.y) / ${highlightNeighbourRange});
          }
        }
        gl_FragColor = vec4(here.x, sum / max(1.0, count), here.y, smoothstep(0.0, 1.0, peakSupport / 2.0));
      }
    `,
  });
  const localScene = new Scene();
  const quad = new Mesh(geometry, first);
  quad.frustumCulled = false;
  localScene.add(quad);
  const center = { value: new Vector2(.5, .5) };
  const votes = new ShaderMaterial({
    uniforms: { local: { value: coherence.texture }, center },
    transparent: true, blending: CustomBlending, blendEquation: AddEquation,
    blendSrc: OneFactor, blendDst: OneFactor,
    depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      uniform highp sampler2D local;
      uniform vec2 center;
      varying vec2 vote;
      ${grid}
      void main() {
        const int votesPerHistogram = 2 * size.x * size.y;
        bool highlight = gl_VertexID >= votesPerHistogram;
        int sampleIndex = (gl_VertexID % votesPerHistogram) / 2;
        ivec2 p = ivec2(sampleIndex % size.x, sampleIndex / size.x);
        vec4 here = texelFetch(local, p, 0);
        // Keep the two vertex workloads contiguous and skip splats that
        // cannot affect the upper tail. Dark scenes can skip most of them.
        gl_PointSize = 1.0;
        if (highlight && (here.w <= 0.0 || here.z <= ${highlightVoteFloor})) {
          vote = vec2(0.0);
          gl_Position = vec4(2.0, 0.0, 0.0, 1.0);
          return;
        }
        vec2 delta = ((vec2(p) + 0.5) / vec2(size) - center) / 0.26;
        float spatial = 0.15 + 0.85 * exp(-0.5 * dot(delta, delta));
        float logSignal = highlight ? here.z : here.x;
        float weight = here.w;
        if (!highlight) {
          float support = 0.0, count = 0.0;
          for (int j = 0; j < 8; j++) {
            ivec2 q = p + offsets[j];
            if (inside(q)) {
              vec2 nearValue = texelFetch(local, q, 0).rg;
              support += affinity(here.x, nearValue.x) * nearValue.y;
              count += 1.0;
            }
          }
          float coherence = 0.6 * here.y + 0.4 * support / max(1.0, count);
          float visible = smoothstep(0.0, 1.0, (here.x - (${darkLimit})) / 4.0);
          weight = (0.008 + 0.992 * visible)
            * (1.0 + 1.5 * smoothstep(0.0, 1.0, (here.x + 1.0) / 6.0))
            * (0.003 + 0.997 * coherence * coherence);
        }
        float positionInBins = max(${darkBin}.0, (logSignal - (${minLogLuminance}.0)) / ${binWidth});
        float lower = min(${bins - 1}.0, floor(positionInBins));
        float fraction = positionInBins - lower;
        bool upper = (gl_VertexID & 1) != 0;
        float bin = upper ? min(${bins - 1}.0, lower + 1.0) : lower;
        float contribution = spatial * weight * (upper ? fraction : 1.0 - fraction);
        vote = highlight ? vec2(0.0, contribution) : vec2(contribution, 0.0);
        gl_Position = vec4(2.0 * (bin + 0.5) / ${bins}.0 - 1.0, 0.0, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vote;
      void main() { gl_FragColor = vec4(vote, 0.0, 0.0); }
    `,
  });
  const voteGeometry = new BufferGeometry();
  // Positions come from gl_VertexID. A compact attribute supplies the draw count.
  voteGeometry.setAttribute('position', new Uint8BufferAttribute(new Uint8Array(width * height * 4 * 3), 3));
  const points = new Points(voteGeometry, votes);
  points.frustumCulled = false;
  const voteScene = new Scene();
  voteScene.add(points);
  return {
    target: histogram,
    prepareShaders() {
      const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
      try {
        renderer.setRenderTarget(coherence);
        const a = renderer.compileAsync(localScene, camera);
        renderer.setRenderTarget(histogram);
        const b = renderer.compileAsync(voteScene, camera);
        return Promise.all([a, b]);
      } finally { renderer.setRenderTarget(previous, face, level); }
    },
    render(at: readonly [number, number]) {
      center.value.set(Math.max(0, Math.min(1, at[0])), 1 - Math.max(0, Math.min(1, at[1])));
      const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
      const clear = renderer.getClearColor(new Color()), alpha = renderer.getClearAlpha();
      try {
        renderer.setRenderTarget(coherence);
        renderer.render(localScene, camera);
        renderer.setRenderTarget(histogram);
        renderer.setClearColor(0, 0);
        renderer.clear(true, false, false);
        renderer.render(voteScene, camera);
      } finally {
        renderer.setClearColor(clear, alpha);
        renderer.setRenderTarget(previous, face, level);
      }
    },
    releaseTargets() { coherence.dispose(); histogram.dispose(); },
    dispose() { coherence.dispose(); histogram.dispose(); first.dispose(); votes.dispose(); voteGeometry.dispose(); },
  };
}
