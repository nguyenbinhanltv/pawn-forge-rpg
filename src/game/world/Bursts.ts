import { Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, ShaderMaterial, TetrahedronGeometry, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { DisposalRegistry } from '../engine/DisposalRegistry';
import { Rng } from '../engine/Rng';

const SHARDS = 480;
const RINGS = 24;

/** Shatter shards, sparks and shock rings. Two draw calls in total. */
export class Bursts {
  private readonly shards: InstancedMesh;
  private readonly pos = new Float32Array(SHARDS * 3);
  private readonly vel = new Float32Array(SHARDS * 3);
  private readonly life = new Float32Array(SHARDS);
  private readonly span = new Float32Array(SHARDS);
  private readonly size = new Float32Array(SHARDS);
  private next = 0;
  private readonly rings: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly ringAt: InstancedBufferAttribute;
  private readonly ringData: InstancedBufferAttribute;
  private readonly ringTint: InstancedBufferAttribute;
  private readonly ringLife: { t: number; span: number; radius: number }[] = Array.from({ length: RINGS }, () => ({ t: 1, span: 1, radius: 1 }));
  private nextRing = 0;
  private readonly rng = new Rng(99);
  private readonly m = new Matrix4();
  private readonly q = new Quaternion();
  private readonly axis = new Vector3();
  private readonly at = new Vector3();
  private readonly scale = new Vector3();
  private readonly tint = new Color();
  live = 0;

  constructor(parent: Object3D, registry: DisposalRegistry) {
    this.shards = registry.track(
      new InstancedMesh(registry.track(new TetrahedronGeometry(1)), registry.track(new MeshBasicMaterial()), SHARDS),
    );
    this.shards.frustumCulled = false;
    this.shards.instanceMatrix.setUsage(DynamicDrawUsage);
    for (let i = 0; i < SHARDS; i++) this.shards.setColorAt(i, this.tint);
    this.shards.count = 0;
    parent.add(this.shards);

    const quad = registry.track(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2));
    const g = registry.track(new InstancedBufferGeometry());
    g.index = quad.index;
    g.setAttribute('position', quad.attributes.position);
    g.setAttribute('uv', quad.attributes.uv);
    const attr = (size: number): InstancedBufferAttribute => new InstancedBufferAttribute(new Float32Array(RINGS * size), size).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.ringAt = attr(3);
    this.ringData = attr(2);
    this.ringTint = attr(3);
    g.setAttribute('aAt', this.ringAt);
    g.setAttribute('aData', this.ringData);
    g.setAttribute('aTint', this.ringTint);
    this.rings = new Mesh(
      g,
      registry.track(
        new ShaderMaterial({
          transparent: true,
          // Drawn over the crowd, or a blast in a melee would be invisible.
          depthTest: false,
          depthWrite: false,
          vertexShader: /* glsl */ `
            attribute vec3 aAt, aTint;
            attribute vec2 aData;
            varying vec2 vUv, vData;
            varying vec3 vTint;
            void main() {
              vUv = uv * 2.0 - 1.0;
              vData = aData;
              vTint = aTint;
              gl_Position = projectionMatrix * viewMatrix * vec4(position * vec3(aData.x, 1.0, aData.x) + aAt, 1.0);
            }`,
          fragmentShader: /* glsl */ `
            varying vec2 vUv, vData;
            varying vec3 vTint;
            void main() {
              float r = length(vUv);
              float t = vData.y;
              float front = 0.12 + 0.86 * (1.0 - pow(1.0 - t, 3.0));
              // Brush-like edge: the radius wavers with angle.
              float a = atan(vUv.y, vUv.x);
              front += 0.025 * sin(a * 9.0 + 2.0) + 0.018 * sin(a * 23.0);
              float band = smoothstep(front - 0.2 * (1.0 - t) - 0.05, front - 0.015, r) * (1.0 - smoothstep(front - 0.012, front, r));
              float wash = (1.0 - smoothstep(0.0, front, r)) * 0.22;
              float alpha = (band + wash) * (1.0 - t) * (1.0 - t * 0.4);
              if (alpha < 0.01) discard;
              gl_FragColor = vec4(vTint * (0.7 + band * 1.6), alpha);
            }`,
        }),
      ),
    );
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 3;
    parent.add(this.rings);
  }

  /** `heat` above 1 makes shards bright enough to bloom. */
  spark(x: number, y: number, z: number, count: number, colour: string, speed = 5, size = 0.09, heat = 2.2): void {
    this.tint.set(colour).multiplyScalar(heat);
    for (let n = 0; n < count; n++) {
      const i = this.next;
      this.next = (this.next + 1) % SHARDS;
      const a = this.rng.range(0, Math.PI * 2);
      const up = this.rng.range(0.15, 1);
      const s = speed * this.rng.range(0.4, 1);
      const flat = Math.sqrt(1 - up * up * 0.8);
      this.pos.set([x, y, z], i * 3);
      this.vel.set([Math.cos(a) * flat * s, up * s, Math.sin(a) * flat * s], i * 3);
      this.span[i] = this.life[i] = this.rng.range(0.3, 0.85);
      this.size[i] = size * this.rng.range(0.6, 1.5);
      this.shards.setColorAt(i, this.tint);
    }
    if (this.shards.instanceColor) this.shards.instanceColor.needsUpdate = true;
  }

  ring(x: number, z: number, radius: number, colour: string, span = 0.7, heat = 1.6): void {
    const i = this.nextRing;
    this.nextRing = (this.nextRing + 1) % RINGS;
    Object.assign(this.ringLife[i], { t: 0, span, radius });
    this.ringAt.setXYZ(i, x, 0.09 + i * 0.002, z);
    this.tint.set(colour).multiplyScalar(heat);
    this.ringTint.setXYZ(i, this.tint.r, this.tint.g, this.tint.b);
    this.ringAt.needsUpdate = this.ringTint.needsUpdate = true;
  }

  update(dt: number): void {
    let live = 0;
    for (let i = 0; i < SHARDS; i++) {
      if (this.life[i] <= 0) {
        this.m.makeScale(0, 0, 0);
        this.shards.setMatrixAt(i, this.m);
        continue;
      }
      live++;
      this.life[i] -= dt;
      const k = i * 3;
      this.vel[k + 1] -= 13 * dt;
      this.pos[k] += this.vel[k] * dt;
      this.pos[k + 1] += this.vel[k + 1] * dt;
      this.pos[k + 2] += this.vel[k + 2] * dt;
      if (this.pos[k + 1] < 0.06) {
        this.pos[k + 1] = 0.06;
        this.vel[k + 1] *= -0.35;
        this.vel[k] *= 0.6;
        this.vel[k + 2] *= 0.6;
      }
      const s = this.size[i] * Math.min(1, (this.life[i] / this.span[i]) * 2.2);
      // Stretch along the direction of travel so sparks read as streaks.
      this.axis.set(this.vel[k], this.vel[k + 1], this.vel[k + 2]);
      const speed = this.axis.length();
      this.q.setFromUnitVectors(UP, speed > 0.01 ? this.axis.divideScalar(speed) : UP);
      this.m.compose(this.at.fromArray(this.pos, k), this.q, this.scale.set(s, s * (1 + speed * 0.28), s));
      this.shards.setMatrixAt(i, this.m);
    }
    this.live = live;
    this.shards.count = live ? SHARDS : 0;
    this.shards.visible = live > 0;
    this.shards.instanceMatrix.needsUpdate = true;

    let any = false;
    this.ringLife.forEach((r, i) => {
      r.t = Math.min(1, r.t + dt / r.span);
      if (r.t < 1) any = true;
      this.ringData.setXY(i, r.t < 1 ? r.radius : 0, r.t);
    });
    this.ringData.needsUpdate = true;
    this.rings.geometry.instanceCount = RINGS;
    this.rings.visible = any;
  }
}

const UP = new Vector3(0, 1, 0);
