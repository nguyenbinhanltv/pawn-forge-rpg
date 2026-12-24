import { Group, Matrix4, Mesh } from 'three';
import type { Object3D } from 'three';
import type { AssetLibrary } from '../engine/AssetLibrary';
import type { DisposalRegistry } from '../engine/DisposalRegistry';
import type { InkMaterials } from '../engine/inkMaterials';
import { lerp } from '../engine/Rng';
import type { ScrapKind } from '../types';
import { InstancePool } from './InstancePool';
import type { SalvageSystem } from './SalvageSystem';

const MESH: Record<ScrapKind, string> = { blade: 'broken_blade', shield: 'cracked_shield', ore: 'ore_pile' };
const KINDS = Object.keys(MESH) as ScrapKind[];
const MAX_DOTS = 90;

/** Scrap on the ground, the runner with their cart, and the dotted route they follow. */
export class SalvageView {
  private readonly pools: Record<ScrapKind, InstancePool>;
  private readonly dots: InstancePool;
  private readonly cart = new Group();
  private readonly load: Mesh;
  private readonly runner: Mesh;
  private readonly wheels: Mesh[];
  private readonly m = new Matrix4();
  private readonly s = new Matrix4();
  instances = 0;

  constructor(assets: AssetLibrary, materials: InkMaterials, parent: Object3D, registry: DisposalRegistry) {
    const pools = {} as Record<ScrapKind, InstancePool>;
    for (const k of KINDS) pools[k] = new InstancePool(assets.geometry(MESH[k]), materials.instanced, 64, parent, registry);
    this.pools = pools;
    this.dots = new InstancePool(assets.geometry('pawn_pylon__crystal'), materials.instanced, MAX_DOTS, parent, registry);
    this.dots.mesh.castShadow = false;

    const part = (name: string): Mesh => {
      const mesh = new Mesh(assets.geometry(name), materials.solid);
      mesh.position.copy(assets.offset(name));
      mesh.castShadow = mesh.receiveShadow = true;
      this.cart.add(mesh);
      return mesh;
    };
    part('runner_cart__body');
    this.load = part('runner_cart__load');
    this.runner = part('runner_cart__runner');
    this.wheels = [part('runner_cart__wheel_r'), part('runner_cart__wheel_l')];
    parent.add(this.cart);
  }

  update(salvage: SalvageSystem, dock: { x: number; z: number }, alpha: number, time: number): void {
    for (const k of KINDS) this.pools[k].begin();
    for (const d of salvage.drops) {
      const pop = Math.min(1, d.age * 5);
      const fade = d.contractId < 0 ? Math.min(1, (45 - d.age) / 2) : 1;
      const k = 1.15 * pop * Math.max(0, fade);
      this.m.makeRotationY(d.yaw).multiply(this.s.makeScale(k, k, k)).setPosition(d.x, 0, d.z);
      // Wrecks that still carry a debt glint so the player can tell them apart.
      this.pools[d.kind].push(this.m, d.contractId >= 0 ? 0.18 + 0.18 * Math.sin(time * 5 + d.id) : 0);
    }
    for (const k of KINDS) this.pools[k].end();

    const c = salvage.cart;
    this.cart.position.set(lerp(c.px, c.x, alpha), 0, lerp(c.pz, c.z, alpha));
    this.cart.rotation.y = lerp(c.pyaw, c.yaw, alpha);
    this.cart.rotation.z = c.stun > 0 ? Math.sin(time * 24) * 0.09 : Math.sin(c.roll * 2.4) * 0.02;
    for (const w of this.wheels) w.rotation.x = c.roll / 0.36;
    const fill = Math.min(1, c.pieces / 9);
    this.load.visible = c.pieces > 0;
    this.load.scale.setScalar(0.55 + fill * 0.6);
    this.runner.position.y = Math.abs(Math.sin(c.roll * 2.2)) * 0.09;

    this.drawRoute(salvage, dock);
    this.instances = salvage.drops.length + this.dots.count;
  }

  private drawRoute(salvage: SalvageSystem, dock: { x: number; z: number }): void {
    this.dots.begin();
    const stops = [dock, ...salvage.waypoints(), dock];
    for (let i = 0; i + 1 < stops.length; i++) {
      const [a, b] = [stops[i], stops[i + 1]];
      const n = Math.max(1, Math.round(Math.hypot(b.x - a.x, b.z - a.z) / 1.3));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        const size = k === 0 && i > 0 ? 0.9 : 0.3;
        this.m.makeScale(size, 0.12, size).setPosition(lerp(a.x, b.x, t), 0.05, lerp(a.z, b.z, t));
        this.dots.push(this.m, 0, -0.75);
      }
    }
    this.dots.end();
  }
}
