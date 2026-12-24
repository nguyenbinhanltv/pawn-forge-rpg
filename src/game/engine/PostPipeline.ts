import { DepthTexture, HalfFloatType, NeutralToneMapping, Vector2, WebGLRenderTarget } from 'three';
import type { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { DisposalRegistry } from './DisposalRegistry';

/** Ink lines along depth creases, plus a paper-toned vignette. */
const INK_SHADER = {
  name: 'InkEdge',
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uTexel: { value: new Vector2() },
    uNear: { value: 0.5 },
    uFar: { value: 260 },
    uAspect: { value: 1.6 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse, tDepth;
    uniform vec2 uTexel;
    uniform float uNear, uFar, uAspect;
    varying vec2 vUv;
    float depth(vec2 uv) { return texture2D(tDepth, uv).x; }
    void main() {
      vec4 colour = texture2D(tDiffuse, vUv);
      // Stored depth is affine in 1/z, so its Laplacian is zero on any flat surface.
      vec2 wobble = uTexel * 0.45 * vec2(sin(vUv.y * 190.0), cos(vUv.x * 230.0));
      vec2 uv = vUv + wobble;
      float c = depth(uv);
      float l = depth(uv - vec2(uTexel.x, 0.0)) + depth(uv + vec2(uTexel.x, 0.0))
              + depth(uv - vec2(0.0, uTexel.y)) + depth(uv + vec2(0.0, uTexel.y)) - 4.0 * c;
      float z = (uNear * uFar) / (uFar - (uFar - uNear) * c);
      float edge = smoothstep(0.012, 0.05, abs(l) * z / uNear);
      edge *= 1.0 - smoothstep(55.0, 110.0, z);
      colour.rgb = mix(colour.rgb, vec3(0.012, 0.013, 0.02), edge * 0.8);
      vec2 q = (vUv - 0.5) * vec2(min(uAspect, 1.6), 1.0);
      colour.rgb *= mix(1.0, 0.62, smoothstep(0.42, 1.05, length(q)));
      gl_FragColor = colour;
    }`,
};

export class PostPipeline {
  private readonly renderer: WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly ink: ShaderPass;
  private readonly bloom: UnrealBloomPass;

  constructor(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, registry: DisposalRegistry, low: boolean) {
    this.renderer = renderer;
    renderer.toneMapping = NeutralToneMapping;
    renderer.toneMappingExposure = 1.02;
    const target = new WebGLRenderTarget(4, 4, { type: HalfFloatType, samples: low ? 0 : 4, depthTexture: new DepthTexture(4, 4) });
    this.composer = registry.track(new EffectComposer(renderer, target));
    // The composer clones the target, so the clone's depth texture needs an owner too.
    for (const t of [this.composer.renderTarget1, this.composer.renderTarget2]) {
      registry.track(t);
      if (t.depthTexture) registry.track(t.depthTexture);
    }
    this.composer.addPass(registry.track(new RenderPass(scene, camera)));
    this.ink = registry.track(new ShaderPass(INK_SHADER));
    this.ink.uniforms.uNear.value = camera.near;
    this.ink.uniforms.uFar.value = camera.far;
    this.composer.addPass(this.ink);
    this.bloom = registry.track(new UnrealBloomPass(new Vector2(4, 4), 0.26, 0.5, 1.0));
    this.composer.addPass(this.bloom);
    this.composer.addPass(registry.track(new OutputPass()));
  }

  resize(width: number, height: number, dpr: number): void {
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(width, height);
    this.ink.uniforms.uTexel.value.set(1 / (width * dpr), 1 / (height * dpr));
    this.ink.uniforms.uAspect.value = width / height;
  }

  render(dt: number): void {
    // The scene has just been drawn into readBuffer when the ink pass runs.
    this.ink.uniforms.tDepth.value = this.composer.readBuffer.depthTexture;
    this.composer.render(dt);
  }
}
