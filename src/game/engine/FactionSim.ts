import { ARENA, CAPTAIN_NAMES, FORCES, ITEMS, MAX_UNITS, PYLON } from '../config';
import { DEMON, FACTIONS, FACTION_NAME, RIGHTEOUS, SIDE } from '../types';
import type { Faction, ItemId, Pylon, SimEvent, Unit } from '../types';
import { clamp } from './Rng';
import type { Rng } from './Rng';

/** What the war tells the rest of the game. */
export interface WarHooks {
  /** The holder fell or their gear wore out while a contract was open. */
  onGearLost(unit: Unit, item: ItemId, contractId: number, died: boolean): void;
  onDeath(unit: Unit, killer: Unit | null): void;
  onBacklash(unit: Unit): void;
  onRaidHit(unit: Unit): void;
  /** Orthodox or Demonic standing, 0..100. */
  standing(faction: Faction): number;
}

interface Army {
  reserves: number;
  reinforce: number;
  captainBack: [number, number];
  surge: number;
  kills: number;
  losses: number;
}

const newUnit = (id: number): Unit => ({
  id, faction: RIGHTEOUS, captain: false, name: '', active: false, state: 'dead',
  x: 0, z: 0, px: 0, pz: 0, yaw: 0, pyaw: 0, kx: 0, kz: 0,
  hp: 0, maxHp: 1, morale: 60, stagger: 0, attackCd: 0, swing: 0, walk: 0, flash: 0,
  target: -1, retarget: 0, grudge: -1, aggro: 0, raid: 0,
  gear: null, gearLeft: 0, contractId: -1, faulty: false, fuse: 0, deadFor: 0, lane: 0,
});

const DEATH_SECONDS = 1.5;

/** Two sects fighting over the valley on their own. The merchant only ever nudges them. */
export class FactionSim {
  readonly units: Unit[] = Array.from({ length: MAX_UNITS }, (_, i) => newUnit(i));
  readonly armies: [Army, Army];
  readonly pylons: Pylon[] = [];
  readonly pylonReady: number[] = Array.from({ length: PYLON.slots }, () => 0);
  /** -100 Demon rout .. +100 Righteous rout. */
  balance = 0;
  /** Mean X of the fighting, positive towards the Righteous camp. */
  front = 0;
  private nextSurge: number = FORCES.surgeEvery * 0.8;
  private readonly rng: Rng;
  private readonly events: SimEvent[];
  private readonly hooks: WarHooks;

  constructor(rng: Rng, events: SimEvent[], hooks: WarHooks) {
    this.rng = rng;
    this.events = events;
    this.hooks = hooks;
    const army = (): Army => ({ reserves: FORCES.reserves, reinforce: 0, captainBack: [0, 0], surge: 0, kills: 0, losses: 0 });
    this.armies = [army(), army()];
    for (const f of FACTIONS) {
      for (let i = 0; i < FORCES.startSoldiers; i++) this.spawn(f, false, 0, rng.range(8, 17));
      this.spawn(f, true, 0, 10);
      this.spawn(f, true, 1, 14);
    }
  }

  // ------------------------------------------------------------------ queries

  unit(id: number): Unit | null {
    const u = id >= 0 ? this.units[id] : undefined;
    return u && u.active && u.state !== 'dead' ? u : null;
  }

  alive(faction: Faction, captainsToo = true): number {
    let n = 0;
    for (const u of this.units) if (u.active && u.state !== 'dead' && u.faction === faction && (captainsToo || !u.captain)) n++;
    return n;
  }

  /** The sect with the upper hand, or null while the field is even. */
  leader(): Faction | null {
    return this.balance > 8 ? RIGHTEOUS : this.balance < -8 ? DEMON : null;
  }

  inTruce(x: number, z: number): boolean {
    for (const p of this.pylons) if ((x - p.x) ** 2 + (z - p.z) ** 2 < PYLON.radius ** 2) return true;
    return false;
  }

  // ------------------------------------------------------------------ commands

  spawn(faction: Faction, captain: boolean, slot = 0, atX?: number): Unit | null {
    const u = this.units.find((v) => !v.active);
    if (!u) return null;
    const spec = captain ? FORCES.captain : FORCES.soldier;
    const x = SIDE[faction] * (atX ?? ARENA.spawnX);
    const z = captain ? (slot ? 3.5 : -3.5) : this.rng.range(ARENA.minZ + 1.5, ARENA.maxZ - 1);
    Object.assign(u, newUnit(u.id), {
      faction, captain, active: true, state: 'advance', x, z, px: x, pz: z,
      yaw: -SIDE[faction] * Math.PI * 0.5, pyaw: -SIDE[faction] * Math.PI * 0.5,
      name: captain ? CAPTAIN_NAMES[faction][slot] : FACTION_NAME[faction].split(' ')[0] + ' disciple',
      hp: spec.hp, maxHp: spec.hp, morale: captain ? 90 : this.rng.range(52, 72),
      attackCd: this.rng.range(0, 0.8), retarget: this.rng.range(0, 0.4), walk: this.rng.range(0, 6), lane: z,
    } satisfies Partial<Unit>);
    return u;
  }

  equip(u: Unit, item: ItemId, contractId: number, faulty: boolean): void {
    u.gear = item;
    u.gearLeft = ITEMS[item].lasts;
    u.contractId = contractId;
    u.faulty = faulty;
    u.fuse = faulty ? this.rng.range(5, 11) : 0;
    u.morale = Math.min(100, u.morale + 12);
    if (item === 'pill') u.hp = Math.min(u.maxHp, u.hp + u.maxHp * 0.45);
  }

  disarm(u: Unit): void {
    u.gear = null;
    u.contractId = -1;
    u.faulty = false;
    u.fuse = 0;
  }

  /** Staggers and hurts everyone near a point. `only` limits it to one sect. */
  shockwave(x: number, z: number, radius: number, damage: number, stagger: number, only: Faction | null): void {
    for (const u of this.units) {
      if (!u.active || u.state === 'dead' || (only !== null && u.faction !== only)) continue;
      const dx = u.x - x;
      const dz = u.z - z;
      const d = Math.hypot(dx, dz);
      if (d > radius) continue;
      const k = 1 - 0.5 * (d / radius);
      this.push(u, dx, dz, 5 * k);
      u.stagger = Math.max(u.stagger, stagger * k * (u.captain ? 0.7 : 1));
      u.morale -= 16 * k;
      u.flash = 1;
      this.hurt(u, damage * k, null);
    }
  }

  placePylon(x: number, z: number): boolean {
    const slot = this.pylonReady.findIndex((t) => t <= 0);
    if (slot < 0) return false;
    this.pylonReady[slot] = PYLON.recharge;
    const px = clamp(x, -ARENA.halfX + 3, ARENA.halfX - 3);
    const pz = clamp(z, ARENA.minZ, ARENA.maxZ);
    this.pylons.push({ slot, x: px, z: pz, left: PYLON.seconds, total: PYLON.seconds });
    this.events.push({ t: 'pylon', x: px, z: pz, r: PYLON.radius, up: true });
    return true;
  }

  /** Reshapes both armies so the field really is at `target`, not just the gauge. */
  forceBalance(target: number): void {
    const t = clamp(target, -92, 92);
    const lead: Faction = t >= 0 ? RIGHTEOUS : DEMON;
    const trail: Faction = lead === RIGHTEOUS ? DEMON : RIGHTEOUS;
    for (const f of FACTIONS) {
      while (this.alive(f, false) < FORCES.soldierCap - 3 && this.spawn(f, false, 0, this.rng.range(3, 14)));
    }
    for (const u of this.units) {
      if (!u.active || u.state === 'dead') continue;
      u.hp = u.maxHp;
      u.stagger = 0;
      u.morale = 70;
    }
    this.front = 0;
    const q = Math.abs(t) / 100 / 1.15;
    const wanted = (this.strength(lead) * (1 - q)) / (1 + q);
    const trailing = this.units.filter((u) => u.active && u.state !== 'dead' && u.faction === trail);
    // Soldiers go first, but always leave a remnant: a scenario should not be an instant wipe-out.
    trailing.sort((a, b) => Number(a.captain) - Number(b.captain) || a.id - b.id);
    for (const u of trailing) {
      if (this.strength(trail) <= wanted || (!u.captain && this.alive(trail, false) <= 5)) continue;
      if (u.captain && this.alive(trail) <= 6) break;
      this.kill(u, null);
    }
    this.balance = t;
  }

  // ------------------------------------------------------------------ step

  step(dt: number, time: number): void {
    this.reinforce(dt);
    this.runSurges(dt, time);
    this.runPylons(dt);
    for (const u of this.units) {
      if (!u.active) continue;
      u.px = u.x;
      u.pz = u.z;
      u.pyaw = u.yaw;
      if (u.state === 'dead') {
        u.deadFor += dt;
        if (u.deadFor > DEATH_SECONDS) u.active = false;
        continue;
      }
      this.think(u, dt);
    }
    this.separate();
    this.measure(dt);
  }

  private reinforce(dt: number): void {
    for (const f of FACTIONS) {
      const a = this.armies[f];
      a.surge = Math.max(0, a.surge - dt);
      a.reinforce -= dt;
      if (a.reinforce <= 0 && a.reserves > 0 && this.alive(f, false) < FORCES.soldierCap) {
        // A sect on the back foot has shorter supply lines and calls up its reserves faster.
        const trailing = clamp(-this.balance * SIDE[f], 0, 100) / 100;
        a.reinforce = FORCES.reinforceEvery * (1 - 0.5 * trailing) * this.rng.range(0.8, 1.2);
        if (this.spawn(f, false)) a.reserves--;
      }
      for (const slot of [0, 1] as const) {
        if (a.captainBack[slot] <= 0) continue;
        a.captainBack[slot] -= dt;
        if (a.captainBack[slot] <= 0) {
          this.spawn(f, true, slot);
          this.log(f === RIGHTEOUS ? 'righteous' : 'demon', `${CAPTAIN_NAMES[f][slot]} returns to the field`);
        }
      }
    }
  }

  private runSurges(dt: number, time: number): void {
    this.nextSurge -= dt;
    if (this.nextSurge > 0 || time < 5) return;
    this.nextSurge = FORCES.surgeEvery * this.rng.range(0.85, 1.15);
    const f: Faction = this.rng.chance(0.5) ? RIGHTEOUS : DEMON;
    this.armies[f].surge = FORCES.surgeSeconds;
    for (let i = 0; i < 4; i++) this.spawn(f, false);
    for (const u of this.units) if (u.active && u.faction === f) u.morale = Math.min(100, u.morale + 18);
    this.events.push({ t: 'surge', faction: f });
    this.log(f === RIGHTEOUS ? 'righteous' : 'demon', `${FACTION_NAME[f]} sounds the war drums and surges forward`);
  }

  private runPylons(dt: number): void {
    for (let i = 0; i < this.pylonReady.length; i++) this.pylonReady[i] = Math.max(0, this.pylonReady[i] - dt);
    for (let i = this.pylons.length - 1; i >= 0; i--) {
      const p = this.pylons[i];
      p.left -= dt;
      if (p.left > 0) continue;
      this.pylons.splice(i, 1);
      this.endTruce(p);
    }
  }

  /** The truce ends, everyone forgets who they were fighting, and some look at the stall. */
  private endTruce(p: Pylon): void {
    let raiders = 0;
    for (const u of this.units) {
      if (!u.active || u.state === 'dead' || (u.x - p.x) ** 2 + (u.z - p.z) ** 2 > PYLON.radius ** 2) continue;
      u.target = -1;
      u.grudge = -1;
      u.aggro = 0;
      u.retarget = 0;
      u.state = 'advance';
      const grievance = clamp((50 - this.hooks.standing(u.faction)) / 160, -0.1, 0.3);
      if (!u.captain && raiders < 3 && this.rng.chance(PYLON.raidChance + grievance)) {
        u.raid = 8;
        raiders++;
      }
    }
    this.events.push({ t: 'pylon', x: p.x, z: p.z, r: PYLON.radius, up: false });
    this.log(raiders ? 'bad' : 'plain', raiders ? `Truce over: ${raiders} disciples turn on the stall` : 'Truce over. The lines close again');
  }

  private think(u: Unit, dt: number): void {
    const spec = u.captain ? FORCES.captain : FORCES.soldier;
    u.flash = Math.max(0, u.flash - dt * 5);
    u.swing = Math.max(0, u.swing - dt * 3);
    u.attackCd -= dt;
    u.aggro = Math.max(0, u.aggro - dt * 0.8);
    this.wearGear(u, dt);
    if (u.state === 'dead') return;

    u.x += u.kx * dt;
    u.z += u.kz * dt;
    u.kx *= 1 - Math.min(1, 6 * dt);
    u.kz *= 1 - Math.min(1, 6 * dt);
    this.confine(u);

    if (u.stagger > 0) {
      u.stagger -= dt;
      u.state = 'stagger';
      return;
    }

    if (this.pylons.length && u.raid <= 0 && this.inTruce(u.x, u.z)) {
      u.state = 'truce';
      u.morale = Math.min(90, u.morale + 5 * dt);
      u.hp = Math.min(u.maxHp, u.hp + 2 * dt);
      u.target = -1;
      this.turn(u, -SIDE[u.faction], 0, dt * 3);
      return;
    }

    u.morale += (60 - u.morale) * 0.02 * dt;
    if (!u.captain && u.state !== 'flee' && u.morale < 14) u.state = 'flee';
    if (u.state === 'flee') {
      u.morale += 9 * dt;
      this.walk(u, SIDE[u.faction] * ARENA.spawnX, u.lane, spec.speed * 1.25, dt);
      if (u.morale < 48) return;
      u.state = 'advance';
    }

    if (u.raid > 0) {
      this.raidStall(u, spec.speed, dt);
      return;
    }

    u.retarget -= dt;
    let foe = this.unit(u.target);
    if (u.retarget <= 0 || !foe || (this.pylons.length > 0 && this.inTruce(foe.x, foe.z))) {
      u.retarget = this.rng.range(0.35, 0.65);
      foe = this.pickTarget(u);
      u.target = foe ? foe.id : -1;
    }
    const haste = (u.gear === 'pill' ? 1.4 : 1) * (this.armies[u.faction].surge > 0 ? 1.12 : 1);
    if (!foe) {
      u.state = 'advance';
      this.walk(u, -SIDE[u.faction] * 18, u.lane, spec.speed * haste, dt);
      return;
    }
    const dx = foe.x - u.x;
    const dz = foe.z - u.z;
    const reach = spec.range + (foe.captain ? 0.4 : 0);
    if (dx * dx + dz * dz > reach * reach) {
      u.state = 'advance';
      this.walk(u, foe.x, foe.z, spec.speed * haste, dt);
      return;
    }
    u.state = 'fight';
    this.turn(u, dx, dz, dt * 10);
    if (u.attackCd <= 0) {
      u.attackCd = (spec.cooldown / haste) * this.rng.range(0.9, 1.15);
      u.swing = 1;
      this.strike(u, foe);
    }
  }

  private wearGear(u: Unit, dt: number): void {
    if (!u.gear) return;
    if (u.faulty) {
      u.fuse -= dt;
      if (u.fuse <= 0) {
        u.faulty = false;
        this.hooks.onBacklash(u);
        return;
      }
    }
    u.gearLeft -= dt;
    if (u.gearLeft > 0) return;
    const { gear, contractId } = u;
    this.disarm(u);
    if (gear === 'pill') {
      // The bill for the Qi comes due.
      u.morale -= 25;
      this.hurt(u, u.maxHp * 0.22, null);
    }
    this.hooks.onGearLost(u, gear, contractId, false);
  }

  private raidStall(u: Unit, speed: number, dt: number): void {
    u.state = 'raid';
    u.raid -= dt;
    const dx = ARENA.counter.x + (u.id % 5) - 2 - u.x;
    const dz = ARENA.counter.z - u.z;
    if (dx * dx + dz * dz > 1.4) {
      this.walk(u, u.x + dx, u.z + dz, speed * 1.2, dt, true);
      return;
    }
    this.turn(u, 0, 1, dt * 8);
    if (u.attackCd <= 0) {
      u.attackCd = 1;
      u.swing = 1;
      this.hooks.onRaidHit(u);
    }
  }

  private pickTarget(u: Unit): Unit | null {
    let best: Unit | null = null;
    let bestScore = Infinity;
    const truces = this.pylons.length > 0;
    for (const v of this.units) {
      if (!v.active || v.state === 'dead' || v.faction === u.faction) continue;
      if (truces && this.inTruce(v.x, v.z)) continue;
      const d = Math.hypot(v.x - u.x, v.z - u.z);
      let score = d;
      if (v.id === u.grudge) score -= Math.min(4, u.aggro);
      if (v.gear === 'shield' && d < 6) score -= 2.5;
      if (v.stagger > 0) score -= 1.5;
      if (v.hp < v.maxHp * 0.3) score -= 1;
      if (v.state === 'flee') score += 4;
      if (score < bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  }

  private strike(u: Unit, foe: Unit): void {
    const base = (u.captain ? FORCES.captain : FORCES.soldier).damage;
    const surge = this.armies[u.faction].surge > 0 ? 1.15 : 1;
    const home = 1 + 0.25 * clamp((u.x * SIDE[u.faction] - 6) / 12, 0, 1);
    const gear = u.gear === 'blade' ? 1.7 : u.gear === 'pill' ? 1.2 : 1;
    const damage = base * gear * surge * home * this.rng.range(0.85, 1.15) * (0.72 + 0.28 * clamp(u.morale / 60, 0, 1.4));
    if (u.gear === 'talisman' && this.rng.chance(0.03)) {
      u.stagger = 0.8; // It is called the Faulty Parry-Talisman for a reason.
      this.events.push({ t: 'parry', x: u.x, z: u.z });
      return;
    }
    this.land(u, foe, damage);
    if (!u.captain) return;
    let cleaved = 0;
    for (const v of this.units) {
      if (cleaved >= 2) break;
      if (v === foe || !v.active || v.state === 'dead' || v.faction === u.faction) continue;
      if ((v.x - foe.x) ** 2 + (v.z - foe.z) ** 2 > 3) continue;
      this.land(u, v, damage * 0.5);
      cleaved++;
    }
  }

  private land(u: Unit, foe: Unit, damage: number): void {
    if (foe.gear === 'talisman' && foe.stagger <= 0 && this.rng.chance(0.42)) {
      u.stagger = Math.max(u.stagger, u.captain ? 0.2 : 0.45);
      this.events.push({ t: 'parry', x: foe.x, z: foe.z });
      return;
    }
    const dealt = foe.gear === 'shield' ? damage * 0.5 : damage;
    if (foe.grudge !== u.id) {
      foe.grudge = u.id;
      foe.aggro = 0;
    }
    foe.aggro += dealt * 0.12;
    foe.morale -= dealt * 0.13;
    foe.flash = 0.8;
    this.push(foe, foe.x - u.x, foe.z - u.z, u.captain ? 2.4 : 0.9);
    this.events.push({ t: 'hit', x: (foe.x + u.x) / 2, z: (foe.z + u.z) / 2, heavy: u.captain || u.gear === 'blade' });
    this.hurt(foe, dealt, u);
  }

  private hurt(u: Unit, damage: number, by: Unit | null): void {
    if (u.state === 'dead') return;
    u.hp -= damage;
    if (u.hp <= 0) this.kill(u, by);
  }

  private kill(u: Unit, by: Unit | null): void {
    u.state = 'dead';
    u.deadFor = 0;
    u.hp = 0;
    const army = this.armies[u.faction];
    army.losses++;
    this.armies[u.faction === RIGHTEOUS ? DEMON : RIGHTEOUS].kills++;
    if (by) by.morale = Math.min(100, by.morale + 9);
    for (const v of this.units) {
      if (!v.active || v.state === 'dead' || v.faction !== u.faction) continue;
      const d2 = (v.x - u.x) ** 2 + (v.z - u.z) ** 2;
      if (d2 < (u.captain ? 200 : 25)) v.morale -= u.captain ? 16 : 5;
    }
    if (u.captain) {
      const slot = CAPTAIN_NAMES[u.faction][0] === u.name ? 0 : 1;
      army.captainBack[slot] = FORCES.captainRespawn;
      this.log(u.faction === RIGHTEOUS ? 'righteous' : 'demon', `${u.name} has fallen`);
    }
    this.events.push({ t: 'death', x: u.x, z: u.z, faction: u.faction, captain: u.captain });
    const { gear, contractId } = u;
    this.disarm(u);
    if (gear) this.hooks.onGearLost(u, gear, contractId, true);
    this.hooks.onDeath(u, by);
  }

  push(u: Unit, dx: number, dz: number, speed: number): void {
    const d = Math.hypot(dx, dz) || 1;
    const k = u.captain ? 0.55 : 1;
    u.kx += (dx / d) * speed * k;
    u.kz += (dz / d) * speed * k;
  }

  private walk(u: Unit, tx: number, tz: number, speed: number, dt: number, free = false): void {
    const dx = tx - u.x;
    const dz = tz - u.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.05) return;
    const step = Math.min(d, speed * dt);
    u.x += (dx / d) * step;
    u.z += (dz / d) * step;
    u.walk += step * 2.6;
    this.turn(u, dx, dz, dt * 8);
    if (!free) this.confine(u);
  }

  private turn(u: Unit, dx: number, dz: number, rate: number): void {
    const want = Math.atan2(dx, dz);
    let diff = want - u.yaw;
    diff -= Math.PI * 2 * Math.round(diff / (Math.PI * 2));
    u.yaw += diff * Math.min(1, rate);
  }

  private confine(u: Unit): void {
    u.x = clamp(u.x, -ARENA.halfX, ARENA.halfX);
    u.z = clamp(u.z, ARENA.minZ, u.raid > 0 ? ARENA.counter.z + 0.4 : ARENA.maxZ);
  }

  private separate(): void {
    const n = this.units.length;
    for (let i = 0; i < n; i++) {
      const a = this.units[i];
      if (!a.active || a.state === 'dead') continue;
      const ra = a.captain ? FORCES.captain.radius : FORCES.soldier.radius;
      for (let j = i + 1; j < n; j++) {
        const b = this.units[j];
        if (!b.active || b.state === 'dead') continue;
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const min = ra + (b.captain ? FORCES.captain.radius : FORCES.soldier.radius);
        const d2 = dx * dx + dz * dz;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 0.01;
        const s = ((min - d) / d) * 0.25;
        const wa = a.captain ? 0.4 : 1;
        const wb = b.captain ? 0.4 : 1;
        a.x -= dx * s * wa;
        a.z -= dz * s * wa;
        b.x += dx * s * wb;
        b.z += dz * s * wb;
      }
    }
  }

  strength(faction: Faction): number {
    let s = 0;
    for (const u of this.units) {
      if (!u.active || u.state === 'dead' || u.faction !== faction) continue;
      const w = u.captain ? 3.5 : 1;
      s += w * (0.35 + 0.65 * (u.hp / u.maxHp)) * (u.gear ? 1.3 : 1) * (u.state === 'flee' ? 0.4 : 1);
    }
    return s;
  }

  private measure(dt: number): void {
    // The front sits halfway between the two armies' centres.
    let rs = 0, rn = 0, ds = 0, dn = 0;
    for (const u of this.units) {
      if (!u.active || u.state === 'dead' || u.state === 'flee') continue;
      if (u.faction === RIGHTEOUS) {
        rs += u.x;
        rn++;
      } else {
        ds += u.x;
        dn++;
      }
    }
    const right = rn ? rs / rn : ARENA.halfX;
    const left = dn ? ds / dn : -ARENA.halfX;
    this.front += ((right + left) / 2 - this.front) * Math.min(1, dt * 1.5);
    const r = this.strength(RIGHTEOUS);
    const d = this.strength(DEMON);
    const share = r + d > 0 ? (r - d) / (r + d) : 0;
    // Pushing the line towards the enemy camp (away from your own) counts for you.
    const raw = 100 * clamp(1.15 * share - 0.35 * (this.front / ARENA.frontX), -1, 1);
    this.balance += (raw - this.balance) * Math.min(1, dt / 3);
  }

  private log(tone: 'righteous' | 'demon' | 'bad' | 'plain', text: string): void {
    this.events.push({ t: 'log', tone, text });
  }
}
