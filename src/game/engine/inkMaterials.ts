import { Color, DataTexture, MeshToonMaterial, NearestFilter, RedFormat, ShaderMaterial } from 'three';
import type { DisposalRegistry } from './DisposalRegistry';

export interface InkMaterials {
  /** Scenery and single props. */
  solid: MeshToonMaterial;
  /** Instanced units and weapons, with a per-instance `aFx` (flash, glow boost). */
  instanced: MeshToonMaterial;
}

/** Strength of emissive faces. Above 1 so they cross the bloom threshold. */
const GLOW = 1.25;

/** Vertex-coloured cel shading. The emissive mask rides in UV.x, so one material covers every asset. */
export function createInkMaterials(registry: DisposalRegistry): InkMaterials {
  const ramp = new DataTexture(new Uint8Array([96, 172, 255]), 3, 1, RedFormat);
  ramp.minFilter = NearestFilter;
  ramp.magFilter = NearestFilter;
  ramp.needsUpdate = true;
  registry.track(ramp);

  const make = (fx: boolean): MeshToonMaterial => {
    const m = new MeshToonMaterial({ vertexColors: true, gradientMap: ramp });
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nvarying float vGlow;\n${fx ? 'attribute vec2 aFx;\nvarying vec2 vFx;' : ''}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>\nvGlow = uv.x;\n${fx ? 'vFx = aFx;' : ''}`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying float vGlow;\n${fx ? 'varying vec2 vFx;' : ''}`)
        .replace(
          '#include <emissivemap_fragment>',
          fx
            ? `totalEmissiveRadiance += vColor.rgb * vGlow * (${GLOW.toFixed(2)} + vFx.y) + vec3(1.0, 0.86, 0.66) * vFx.x * 0.55;`
            : `totalEmissiveRadiance += vColor.rgb * vGlow * ${GLOW.toFixed(2)};`,
        );
    };
    m.customProgramCacheKey = () => `ink-${fx}`;
    return registry.track(m);
  };
  return { solid: make(false), instanced: make(true) };
}

/** Dusk gradient behind the ridgelines, with a low sun that lights the haze. */
export function createSkyMaterial(registry: DisposalRegistry): ShaderMaterial {
  return registry.track(
    new ShaderMaterial({
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: {
        uTop: { value: new Color('#2a4456') },
        uMid: { value: new Color('#8fa9a8') },
        uLow: { value: new Color('#e2c79c') },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * vec4(mat3(modelViewMatrix) * position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop, uMid, uLow;
        varying vec3 vDir;
        void main() {
          float h = normalize(vDir).y;
          vec3 c = mix(uLow, uMid, smoothstep(0.0, 0.2, h));
          c = mix(c, uTop, smoothstep(0.16, 0.62, h));
          float sun = max(0.0, dot(normalize(vDir), normalize(vec3(-0.78, 0.2, -0.6))));
          c += vec3(1.0, 0.72, 0.4) * (pow(sun, 24.0) * 0.35 + smoothstep(0.9975, 0.998, sun) * 0.9);
          gl_FragColor = vec4(c, 1.0);
        }`,
    }),
  );
}
