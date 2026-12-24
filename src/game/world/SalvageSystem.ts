import { ARENA, CART, ROUTES } from '../config';
import type { Drop, ItemId, Point, RouteId, ScrapKind, SimEvent } from '../types';
import type { EconomyEngine } from '../engine/EconomyEngine';
import type { FactionSim } from '../engine/FactionSim';
import type { Rng } from '../engine/Rng';

const DROP_LIFE = 45;
const MAX_DROPS = 60;
const KIND: Record<ItemId, { kind: ScrapKind; value: number }> = {
  blade: { kind: 'blade', value: 2 },
  talisman: { kind: 'ore', value: 1 },
  shield: { kind: 'shield', value: 3 },
  pill: { kind: 'ore', value: 1 },
};

export interface Cart {
  x: number;
  z: number;
  px: number;
  pz: number;
  yaw: number;
  pyaw: number;
  load: number;
  pieces: number;
  wrecks: number[];
  stun: number;
  roll: number;
  leg: number;
  homing: boolean;
}

/** Scrap left by the fallen, and the runner who goes out to fetch it. */
export class SalvageSystem {
  readonly drops: Drop[] = [];
  readonly cart: Cart = {
    x: ARENA.dock.x, z: ARENA.dock.z, px: ARENA.dock.x, pz: ARENA.dock.z, yaw: Math.PI, pyaw: Math.PI,
    load: 0, pieces: 0, wrecks: [], stun: 0, roll: 0, leg: 0, homing: false,
  };
  route: RouteId = 'midline';
  /** Waypoints drawn by the player for the custom route. */
  readonly custom: Point[] = [];
  delivered = 0;
  private nextId = 1;
  private readonly rng: Rng;
  private readonly events: SimEvent[];

  constructor(rng: Rng, events: SimEvent[]) {
    this.rng = rng;
    this.events = events;
  }

  waypoints(): readonly Point[] {
    if (this.route !== 'custom') return ROUTES[this.route].points;
    return this.custom.length ? this.custom : ROUTES.rim.points;
  }

  setRoute(route: RouteId): void {
    this.route = route;
    this.cart.leg = 0;
  }

  setCustom(points: Point[]): void {
    this.custom.length = 0;
    for (const p of points.slice(0, 5)) {
      this.custom.push({
        x: Math.max(-ARENA.halfX, Math.min(ARENA.halfX, p.x)),
        z: Math.max(ARENA.minZ, Math.min(ARENA.maxZ + 1, p.z)),
      });
    }
    this.setRoute('custom');
  }

  /** Something left behind when gear broke or its owner fell. */
  dropGear(item: ItemId, x: number, z: number, contractId: number): void {
    this.drop(KIND[item].kind, KIND[item].value, x, z, contractId);
  }

  dropOre(x: number, z: number): void {
    if (this.rng.chance(0.4)) this.drop('ore', 1, x, z, -1);
  }

  private drop(kind: ScrapKind, value: number, x: number, z: number, contractId: number): void {
    if (this.drops.length >= MAX_DROPS) {
      const i = this.drops.findIndex((d) => d.contractId < 0);
      if (i >= 0) this.drops.splice(i, 1);
    }
    this.drops.push({
      id: this.nextId++, kind, value, contractId, age: 0, yaw: this.rng.range(0, Math.PI * 2),
      x: x + this.rng.range(-0.5, 0.5), z: z + this.rng.range(-0.5, 0.5),
    });
  }

  wreckOf(contractId: number): Drop | null {
    return this.drops.find((d) => d.contractId === contractId) ?? null;
  }

  clearWreck(contractId: number): void {
    const i = this.drops.findIndex((d) => d.contractId === contractId);
    if (i >= 0) this.drops.splice(i, 1);
    const w = this.cart.wrecks.indexOf(contractId);
    if (w >= 0) this.cart.wrecks.splice(w, 1);
  }

  step(dt: number, sim: FactionSim, eco: EconomyEngine): void {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.age += dt;
      // Wrecks under contract stay until the debt is written off.
      if (d.age > DROP_LIFE && d.contractId < 0) this.drops.splice(i, 1);
    }
    this.moveCart(dt, sim, eco);
  }

  private moveCart(dt: number, sim: FactionSim, eco: EconomyEngine): void {
    const c = this.cart;
    c.px = c.x;
    c.pz = c.z;
    c.pyaw = c.yaw;
    if (c.stun > 0) {
      c.stun -= dt;
      return;
    }
    const route = this.waypoints();
    let goal: Point = ARENA.dock;
    if (!c.homing) {
      goal = route[Math.min(c.leg, route.length - 1)];
      const find = this.nearestDrop(goal);
      if (find) goal = find;
    }
    const dx = goal.x - c.x;
    const dz = goal.z - c.z;
    const d = Math.hypot(dx, dz);
    if (d > 0.05) {
      const step = Math.min(d, CART.speed * dt);
      c.x += (dx / d) * step;
      c.z += (dz / d) * step;
      c.roll += step;
      let diff = Math.atan2(dx, dz) - c.yaw;
      diff -= Math.PI * 2 * Math.round(diff / (Math.PI * 2));
      c.yaw += diff * Math.min(1, dt * 6);
    }
    this.collect();
    if (d < 0.4) this.arrive(route.length, eco);
    if (!c.homing || c.z < ARENA.maxZ) this.risk(dt, sim);
  }

  private nearestDrop(towards: Point): Drop | null {
    const c = this.cart;
    let best: Drop | null = null;
    let bestScore = Infinity;
    for (const d of this.drops) {
      const near = Math.hypot(d.x - c.x, d.z - c.z);
      if (near > CART.detour) continue;
      const score = near + 0.2 * Math.hypot(d.x - towards.x, d.z - towards.z) - (d.contractId >= 0 ? 3 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = d;
      }
    }
    return best;
  }

  private collect(): void {
    const c = this.cart;
    if (c.pieces >= CART.capacity) {
      c.homing = true;
      return;
    }
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      if ((d.x - c.x) ** 2 + (d.z - c.z) ** 2 > CART.reach ** 2) continue;
      this.drops.splice(i, 1);
      c.load += d.value;
      c.pieces++;
      if (d.contractId >= 0) c.wrecks.push(d.contractId);
      this.events.push({ t: 'pickup', x: d.x, z: d.z });
      if (c.pieces >= CART.capacity) {
        c.homing = true;
        return;
      }
    }
  }

  private arrive(legs: number, eco: EconomyEngine): void {
    const c = this.cart;
    if (!c.homing) {
      c.leg++;
      if (c.leg >= legs) c.homing = true;
      return;
    }
    if (c.load > 0) {
      eco.scrap += c.load;
      eco.addHeat(c.load * 0.3);
      this.delivered += c.load;
      for (const id of c.wrecks) eco.redeemWreck(id);
      this.events.push({ t: 'unload' });
    }
    c.load = 0;
    c.pieces = 0;
    c.wrecks.length = 0;
    c.leg = 0;
    c.homing = false;
  }

  private risk(dt: number, sim: FactionSim): void {
    const c = this.cart;
    if (sim.inTruce(c.x, c.z)) return;
    let brawlers = 0;
    for (const u of sim.units) {
      if (u.active && u.state === 'fight' && (u.x - c.x) ** 2 + (u.z - c.z) ** 2 < 4) brawlers++;
    }
    if (!brawlers || !this.rng.chance(Math.min(0.3, brawlers * 0.05) * dt)) return;
    c.stun = 3;
    const spilled = Math.ceil(c.load / 2);
    c.load -= spilled;
    c.pieces = Math.ceil(c.pieces / 2);
    this.events.push({ t: 'cartHit', x: c.x, z: c.z });
    this.events.push({ t: 'log', tone: 'bad', text: spilled ? `The runner was hit and lost ${spilled} scrap` : 'The runner was hit' });
  }
}
