import { Color, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, PlaneGeometry, ShaderMaterial, Vector3 } from 'three';
import type { Object3D } from 'three';
import type { AssetLibrary } from '../engine/AssetLibrary';
import type { DisposalRegistry } from '../engine/DisposalRegistry';
import type { InkMaterials } from '../engine/inkMaterials';
import { lerp } from '../engine/Rng';
import type { Contract, Unit } from '../types';
import { InstancePool } from './InstancePool';
import type { ItemPools } from './ItemPools';

const PARTS = ['body', 'arm_r', 'arm_l', 'leg_r', 'leg_l'] as const;
const MAX_BARS = 8;

interface Rig {
  pools: InstancePool[];
  pivots: Vector3[];
  hand: Vector3;
  scale: number;
}

const ease = (t: number): number => t * t * (3 - 2 * t);

/** Turns simulation units into instanced, procedurally animated limbs. */
export class UnitView {
  private readonly rigs: Record<string, Rig> = {};
  private readonly sidearms: InstancePool[];
  private readonly sidearmGrips: Matrix4[];
  private readonly markers: InstancePool;
  private readonly bars: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly barAt: InstancedBufferAttribute;
  private readonly barData: InstancedBufferAttribute;
  private readonly root = new Matrix4();
  private readonly limb = new Matrix4();
  private readonly a = new Matrix4();
  private readonly b = new Matrix4();
  /** Units whose purchase is still in the air. */
  readonly awaiting = new Set<number>();
  instances = 0;

  constructor(assets: AssetLibrary, materials: InkMaterials, parent: Object3D, registry: DisposalRegistry) {
    for (const [f, sect] of ['righteous', 'demon'].entries()) {
      for (const rank of ['soldier', 'captain']) {
        const name = `${sect}_${rank}`;
        const capacity = rank === 'captain' ? 8 : 64;
        this.rigs[`${f}${rank === 'captain' ? 1 : 0}`] = {
          pools: PARTS.map((p) => new InstancePool(assets.geometry(`${name}__${p}`), materials.instanced, capacity, parent, registry)),
          pivots: PARTS.map((p) => assets.offset(`${name}__${p}`)),
          hand: assets.offset(`${name}__socket_weapon`),
          scale: rank === 'captain' ? 1.32 : 1,
        };
      }
    }
    this.sidearms = ['righteous', 'demon'].map((s) => new InstancePool(assets.geometry(`${s}_sidearm`), materials.instanced, 72, parent, registry));
    this.sidearmGrips = ['righteous', 'demon'].map((s) => {
      const g = assets.offset(`${s}_sidearm__grip`);
      return new Matrix4().makeTranslation(-g.x, -g.y, -g.z);
    });
    this.markers = new InstancePool(assets.geometry('pawn_pylon__crystal'), materials.instanced, 72, parent, registry);
    this.markers.mesh.castShadow = false;

    const quad = registry.track(new PlaneGeometry(1, 1));
    const geometry = registry.track(new InstancedBufferGeometry());
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.attributes.position);
    geometry.setAttribute('uv', quad.attributes.uv);
    this.barAt = new InstancedBufferAttribute(new Float32Array(MAX_BARS * 3), 3).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    this.barData = new InstancedBufferAttribute(new Float32Array(MAX_BARS * 3), 3).setUsage(DynamicDrawUsage) as InstancedBufferAttribute;
    geometry.setAttribute('aAt', this.barAt);
    geometry.setAttribute('aData', this.barData);
    const material = registry.track(
      new ShaderMaterial({
        transparent: true,
        depthTest: false,
        uniforms: { uJade: { value: new Color('#5fd3a8') }, uCrimson: { value: new Color('#ff5a48') } },
        vertexShader: /* glsl */ `
          attribute vec3 aAt, aData;
          varying vec2 vUv;
          varying vec3 vData;
          void main() {
            vUv = uv;
            vData = aData;
            vec4 p = viewMatrix * vec4(aAt, 1.0);
            p.xy += position.xy * vec2(2.4, 0.34);
            gl_Position = projectionMatrix * p;
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uJade, uCrimson;
          varying vec2 vUv;
          varying vec3 vData;
          void main() {
            vec2 e = min(vUv, 1.0 - vUv) * vec2(2.4, 0.34);
            vec3 c = vec3(0.02);
            if (min(e.x, e.y) > 0.045) {
              // Health on top, morale as a thin line below.
              float fill = vUv.y > 0.42 ? vData.x : vData.y;
              vec3 on = vUv.y > 0.42 ? mix(uJade, uCrimson, vData.z) : vec3(0.95, 0.82, 0.5);
              c = vUv.x < fill ? on : vec3(0.09);
            }
            gl_FragColor = vec4(c, 0.92);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.bars = new Mesh(geometry, material);
    this.bars.frustumCulled = false;
    this.bars.renderOrder = 10;
    parent.add(this.bars);
  }

  update(units: readonly Unit[], contracts: readonly Contract[], items: ItemPools, alpha: number, time: number, selected: number): void {
    for (const rig of Object.values(this.rigs)) for (const p of rig.pools) p.begin();
    for (const p of this.sidearms) p.begin();
    this.markers.begin();
    let bars = 0;
    let drawn = 0;
    for (const u of units) {
      if (!u.active) continue;
      drawn++;
      this.draw(u, items, alpha, time);
      if ((u.captain || u.id === selected) && u.state !== 'dead' && bars < MAX_BARS) {
        this.barAt.setXYZ(bars, lerp(u.px, u.x, alpha), u.captain ? 4.1 : 2.9, lerp(u.pz, u.z, alpha));
        this.barData.setXYZ(bars, Math.max(0, u.hp / u.maxHp), Math.max(0, Math.min(1, u.morale / 100)), u.faction);
        bars++;
      }
    }
    // A coin shard hangs over anyone behind on their payments.
    for (const c of contracts) {
      if (c.status !== 'overdue' && c.status !== 'defaulted') continue;
      const u = units[c.unitId];
      if (!u || !u.active || u.state === 'dead') continue;
      const hard = c.status === 'defaulted';
      const y = (u.captain ? 4.7 : 2.95) + Math.sin(time * 4 + u.id) * 0.08;
      this.a.makeRotationY(time * (hard ? 5 : 2.5)).scale(new Vector3(1, 1, 1).multiplyScalar(hard ? 0.95 : 0.7));
      this.a.setPosition(lerp(u.px, u.x, alpha), y, lerp(u.pz, u.z, alpha));
      this.markers.push(this.a, hard ? 0.5 + 0.5 * Math.sin(time * 12) : 0, 1);
    }
    for (const rig of Object.values(this.rigs)) for (const p of rig.pools) p.end();
    for (const p of this.sidearms) p.end();
    this.markers.end();
    this.bars.geometry.instanceCount = bars;
    this.bars.visible = bars > 0;
    this.barAt.needsUpdate = true;
    this.barData.needsUpdate = true;
    this.instances = drawn;
  }

  private draw(u: Unit, items: ItemPools, alpha: number, time: number): void {
    const rig = this.rigs[`${u.faction}${u.captain ? 1 : 0}`];
    const k = rig.scale;
    const x = lerp(u.px, u.x, alpha);
    const z = lerp(u.pz, u.z, alpha);
    const yaw = lerp(u.pyaw, u.yaw, alpha);
    const moving = u.state === 'advance' || u.state === 'flee' || u.state === 'raid';
    const stride = moving ? Math.sin(u.walk) : 0;
    const idle = Math.sin(time * 2.2 + u.id * 1.7);
    const swing = ease(u.swing);

    let lean = moving ? (u.state === 'flee' ? 0.32 : 0.14) : 0;
    let roll = 0;
    let y = moving ? Math.abs(Math.cos(u.walk)) * 0.07 : 0;
    let armR = 0.35 + idle * 0.05 - stride * 0.4 + swing * 2.1;
    let armL = 0.25 - idle * 0.05 + stride * 0.45;
    if (u.state === 'fight') {
      lean = 0.1 + (1 - Math.abs(swing * 2 - 1)) * 0.16;
      armR = Math.max(armR, 0.9 + idle * 0.08);
    } else if (u.state === 'stagger') {
      lean = -0.36;
      roll = Math.sin(time * 26 + u.id) * 0.13;
      armR = armL = 2.1 + Math.sin(time * 19 + u.id) * 0.35;
    } else if (u.state === 'truce') {
      armR = armL = 0.15 + idle * 0.04;
    } else if (u.state === 'flee') {
      armR = armL = 2.6 + stride * 0.4;
    } else if (u.state === 'dead') {
      lean = -1.5 * Math.min(1, u.deadFor / 0.35) ** 2;
      y = 0.12 - Math.max(0, u.deadFor - 0.8) * 1.4;
      armR = armL = 1.4;
    }
    const flash = u.flash * 0.7;

    this.root.makeRotationY(yaw);
    if (lean || roll) this.root.multiply(this.a.makeRotationX(lean)).multiply(this.a.makeRotationZ(roll));
    this.root.setPosition(x, y, z);

    const angles = [0, -armR, -armL, stride * 0.7, -stride * 0.7];
    for (let i = 0; i < PARTS.length; i++) {
      const pivot = rig.pivots[i];
      if (i === 0) this.limb.copy(this.root);
      else {
        this.a.makeRotationX(angles[i]).setPosition(pivot.x, pivot.y, pivot.z);
        this.limb.multiplyMatrices(this.root, this.a);
      }
      rig.pools[i].push(this.limb, flash);
      if (i === 1) this.drawHand(u, rig, items, time);
    }

    const gear = this.awaiting.has(u.id) ? null : u.gear;
    if (!gear || gear === 'blade') return;
    const glow = this.fuseGlow(u, time);
    if (gear === 'shield') {
      this.a.makeRotationX(-0.12).setPosition(0.2 * k, 1.0 * k, 0.55 * k);
      items.push(gear, this.b.multiplyMatrices(this.root, this.a).scale(SCALE[u.captain ? 1 : 0]), flash, glow);
    } else if (gear === 'talisman') {
      const t = time * 1.4 + u.id;
      this.a.makeRotationY(t).setPosition(x + Math.sin(t) * 0.85 * k, 1.5 * k + Math.sin(time * 3 + u.id) * 0.1, z + Math.cos(t) * 0.85 * k);
      items.push(gear, this.a.scale(SCALE[2]), flash, glow);
    } else {
      this.a.makeRotationY(time * 3).setPosition(x, 2.55 * k + Math.sin(time * 4 + u.id) * 0.08, z);
      items.push(gear, this.a.scale(SCALE[2]), flash, glow);
    }
  }

  private drawHand(u: Unit, rig: Rig, items: ItemPools, time: number): void {
    this.a.makeRotationX(1.25).setPosition(rig.hand.x, rig.hand.y, rig.hand.z);
    this.b.multiplyMatrices(this.limb, this.a);
    if (u.gear === 'blade' && !this.awaiting.has(u.id)) {
      items.push('blade', this.b.scale(SCALE[u.captain ? 1 : 0]), u.flash * 0.5, this.fuseGlow(u, time));
      return;
    }
    if (u.captain) this.b.scale(SCALE[3]);
    this.sidearms[u.faction].push(this.b.multiply(this.sidearmGrips[u.faction]), u.flash * 0.5);
  }

  /** Faulty goods pulse faster as the fuse runs down. */
  private fuseGlow(u: Unit, time: number): number {
    return u.faulty ? 1.2 + Math.sin(time * (30 / (1 + u.fuse))) * 1.2 : 0;
  }
}

/** soldier gear, captain gear, floating charms, captain sidearm */
const SCALE = [new Vector3(1.05, 1.05, 1.05), new Vector3(1.42, 1.42, 1.42), new Vector3(0.95, 0.95, 0.95), new Vector3(1.6, 1.6, 1.6)];
