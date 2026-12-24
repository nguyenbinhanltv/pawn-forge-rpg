import { BufferAttribute, Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Quaternion, ShaderMaterial, TorusGeometry, Vector3 } from 'three';
import type { Object3D } from 'three';
import { REPO } from '../config';
import type { DisposalRegistry } from '../engine/DisposalRegistry';
import { lerp } from '../engine/Rng';
import type { Contract, Recall, Unit } from '../types';
import type { Bursts } from './Bursts';
import type { ItemPools } from './ItemPools';

const SEGMENTS = 22;
const MAX_TETHERS = 80;
const MAX_LINKS = 900;
const LINK_SPACING = 0.52;

const TINT = {
  active: new Color('#ffc552').multiplyScalar(1.25),
  overdue: new Color('#ff8a2b').multiplyScalar(1.7),
  defaulted: new Color('#ff3524').multiplyScalar(2.1),
};

/**
 * The stall's grip on its property. Idle contracts are thin glowing tethers (one instanced
 * strip). A recall throws a real chain, link by link, and reels the goods home along it.
 */
export class RepoBeamVFX {
  private readonly strips: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly end: InstancedBufferAttribute;
  private readonly tint: InstancedBufferAttribute;
  private readonly style: InstancedBufferAttribute;
  private readonly links: InstancedMesh;
  private readonly anchor = new Vector3();
  private readonly m = new Matrix4();
  private readonly spin = new Matrix4();
  private readonly dir = new Vector3();
  private readonly at = new Vector3();
  private readonly q = new Quaternion();
  private readonly roll = new Quaternion();
  private readonly one = new Vector3(1, 1, 1);
  private readonly colour = new Color();
  tethers = 0;
  linkCount = 0;

  constructor(parent: Object3D, anchor: Vector3, registry: DisposalRegistry) {
    this.anchor.copy(anchor);
    const g = registry.track(new InstancedBufferGeometry());
    const pos = new Float32Array((SEGMENTS + 1) * 2 * 3);
    const index: number[] = [];
    for (let i = 0; i <= SEGMENTS; i++) {
      pos.set([i / SEGMENTS, -1, 0, i / SEGMENTS, 1, 0], i * 6);
      if (i < SEGMENTS) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setIndex(index);
    const attr = (size: number): InstancedBufferAttribute => new InstancedBufferAttribute(new Float32Array(MAX_TETHERS * size), size).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.end = attr(3);
    this.tint = attr(3);
    this.style = attr(3);
    g.setAttribute('aEnd', this.end);
    g.setAttribute('aTint', this.tint);
    g.setAttribute('aStyle', this.style);
    this.strips = new Mesh(
      g,
      registry.track(
        new ShaderMaterial({
          transparent: true,
          depthWrite: false,
          side: 2,
          uniforms: { uAnchor: { value: this.anchor }, uTime: { value: 0 } },
          vertexShader: /* glsl */ `
            uniform vec3 uAnchor;
            attribute vec3 aEnd, aTint, aStyle; // style: tension, half width, phase
            varying vec3 vTint, vStyle;
            varying vec2 vAcross;
            varying float vNear;
            vec3 curve(float t) {
              vec3 p = mix(uAnchor, aEnd, t);
              float span = distance(uAnchor, aEnd);
              p.y += sin(3.14159 * t) * (0.08 + 0.1 * span) * (1.0 - aStyle.x);
              return p;
            }
            void main() {
              float t = position.x;
              vec3 p = curve(t);
              vec3 tangent = curve(min(1.0, t + 0.02)) - curve(max(0.0, t - 0.02));
              vec3 side = normalize(cross(tangent, cameraPosition - p));
              vAcross = vec2(position.y, t * distance(uAnchor, aEnd));
              vTint = aTint;
              vStyle = aStyle;
              // Keep a tether a thin line on screen however close the camera gets to it.
              float away = distance(cameraPosition, p);
              float halfWidth = aStyle.y * min(1.0, away / 26.0);
              vNear = smoothstep(2.0, 9.0, away);
              gl_Position = projectionMatrix * viewMatrix * vec4(p + side * position.y * halfWidth, 1.0);
            }`,
          fragmentShader: /* glsl */ `
            uniform float uTime;
            varying vec3 vTint, vStyle;
            varying vec2 vAcross;
            varying float vNear;
            void main() {
              // Links slide towards the stall: that is where the money goes.
              float s = fract(vAcross.y * 1.15 + uTime * (1.2 + vStyle.x * 6.0) + vStyle.z);
              float link = smoothstep(0.0, 0.12, s) * (1.0 - smoothstep(0.62, 0.74, s));
              float core = 1.0 - smoothstep(0.45, 1.0, abs(vAcross.x));
              float alpha = core * mix(0.22, 0.95, link) * vNear;
              gl_FragColor = vec4(vTint * (0.55 + link * 0.75), alpha);
            }`,
        }),
      ),
    );
    this.strips.frustumCulled = false;
    this.strips.renderOrder = 4;
    parent.add(this.strips);

    const torus = registry.track(new TorusGeometry(0.17, 0.055, 4, 7).scale(1, 1.55, 1));
    this.links = registry.track(new InstancedMesh(torus, registry.track(new MeshBasicMaterial()), MAX_LINKS));
    this.links.instanceMatrix.setUsage(DynamicDrawUsage);
    this.links.frustumCulled = false;
    this.links.setColorAt(0, this.colour);
    this.links.count = 0;
    parent.add(this.links);
  }

  update(contracts: readonly Contract[], units: readonly Unit[], recalls: readonly Recall[], items: ItemPools, bursts: Bursts, alpha: number, time: number, dt: number, selected: number): void {
    let n = 0;
    for (const c of contracts) {
      if (n >= MAX_TETHERS) break;
      if (c.mode === 'upfront' || c.recalling || (c.status !== 'active' && c.status !== 'overdue' && c.status !== 'defaulted')) continue;
      const u = units[c.unitId];
      if (!u || !u.active || u.state === 'dead') continue;
      const chosen = c.unitId === selected;
      this.end.setXYZ(n, lerp(u.px, u.x, alpha), u.captain ? 1.75 : 1.25, lerp(u.pz, u.z, alpha));
      const tint = TINT[c.status];
      const pulse = c.status === 'defaulted' ? 0.75 + 0.35 * Math.sin(time * 9 + c.id) : 1;
      this.tint.setXYZ(n, tint.r * pulse, tint.g * pulse, tint.b * pulse);
      const width = (c.status === 'active' ? 0.045 : 0.08) * (chosen ? 2 : 1);
      this.style.setXYZ(n, c.status === 'active' ? 0 : c.status === 'overdue' ? 0.25 : 0.5, width, (c.id * 0.37) % 1);
      n++;
    }
    this.tethers = n;
    this.strips.geometry.instanceCount = n;
    this.strips.visible = n > 0;
    this.strips.material.uniforms.uTime.value = time;
    this.end.needsUpdate = this.tint.needsUpdate = this.style.needsUpdate = true;
    this.drawChains(recalls, items, bursts, alpha, time, dt);
  }

  private drawChains(recalls: readonly Recall[], items: ItemPools, bursts: Bursts, alpha: number, time: number, dt: number): void {
    let n = 0;
    for (const r of recalls) {
      const biting = r.phase === 'bite';
      this.at.set(lerp(r.px, r.x, alpha), lerp(r.py, r.y, alpha), lerp(r.pz, r.z, alpha));
      if (biting) {
        // The hook shoots out from the winch before it bites.
        this.at.lerpVectors(this.anchor, this.at, Math.min(1, (r.t / REPO.biteSeconds) * 1.25));
      } else {
        this.spin.makeRotationY(time * 14 + r.id).multiply(this.m.makeRotationX(time * 9));
        items.push(r.item, this.spin.scale(BIG).setPosition(this.at), 0.2, 0.6);
        if (dt > 0 && Math.sin(time * 77 + r.id) > -0.4) bursts.spark(this.at.x, this.at.y, this.at.z, 1, '#ffb347', 2.2, 0.07);
      }
      this.dir.subVectors(this.at, this.anchor);
      const length = this.dir.length();
      if (length < 0.2) continue;
      this.dir.divideScalar(length);
      this.q.setFromUnitVectors(UP, this.dir);
      this.colour.set(r.goodStanding ? '#ffd98a' : '#ff6a2a').multiplyScalar(biting ? 1.05 : 1.35);
      const slide = biting ? 0 : (time * 9) % (LINK_SPACING * 2);
      const total = Math.floor(length / LINK_SPACING);
      for (let i = 0; i < total && n < MAX_LINKS; i++) {
        const d = length - i * LINK_SPACING - slide;
        if (d < 0) continue;
        // Alternate links sit at right angles, like real chain.
        this.roll.setFromAxisAngle(UP, i % 2 ? Math.PI / 2 : 0).premultiply(this.q);
        const shiver = biting ? 0 : Math.sin(d * 2.1 - time * 40) * 0.06;
        this.m.compose(this.at.copy(this.anchor).addScaledVector(this.dir, d), this.roll, this.one);
        this.m.elements[13] += shiver;
        this.links.setMatrixAt(n, this.m);
        this.links.setColorAt(n, this.colour);
        n++;
      }
    }
    this.linkCount = n;
    this.links.count = n;
    this.links.visible = n > 0;
    if (!n) return;
    this.links.instanceMatrix.needsUpdate = true;
    if (this.links.instanceColor) this.links.instanceColor.needsUpdate = true;
  }
}

const UP = new Vector3(0, 1, 0);
const BIG = new Vector3(1.35, 1.35, 1.35);
