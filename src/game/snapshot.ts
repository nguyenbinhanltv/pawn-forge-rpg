import { CAMPAIGN_SECONDS, MARKET, PYLON, SIM_DT } from './config';
import { canRecall, isBad, isOpen } from './engine/EconomyEngine';
import type { Settlement, Simulation } from './engine/Simulation';
import { DEMON, ITEM_IDS, RIGHTEOUS } from './types';
import type { CameraPreset, ContractMode, ContractStatus, EndingId, Faction, ItemId, LogTone, RouteId, Scenario } from './types';

export type Phase = 'intro' | 'running' | 'paused' | 'ended';
export type Placing = 'pylon' | 'route' | null;
/** What a first-time player is shown how to do. True once done or dismissed. */
export interface Tried {
  terms: boolean;
  subsidy: boolean;
  repo: boolean;
}

export interface ItemRow {
  id: ItemId;
  stock: number;
  queued: number;
  price: number;
  mode: ContractMode;
  /** Quote per sect after subsidy, faulty discount and bidding war. */
  quote: [number, number];
  demand: [number, number];
  bidding: boolean;
  cost: number;
  oreBought: boolean;
  canForge: boolean;
}

export interface DebtRow {
  id: number;
  unitId: number;
  holder: string;
  captain: boolean;
  faction: Faction;
  item: ItemId;
  mode: ContractMode;
  status: ContractStatus;
  outstanding: number;
  faulty: boolean;
}

export interface SelectedUnit {
  id: number;
  name: string;
  faction: Faction;
  captain: boolean;
  hp: number;
  morale: number;
  gear: ItemId | null;
  contract: DebtRow | null;
}

export interface LogLine {
  id: number;
  at: number;
  tone: LogTone;
  text: string;
}

export interface PerfStats {
  fps: number;
  frameMs: number;
  calls: number;
  triangles: number;
  instances: number;
  geometries: number;
  textures: number;
  programs: number;
  tracked: number;
  dpr: number;
}

/** Everything the React HUD knows. A fresh immutable object, published about 12 times a second. */
export interface HudSnapshot {
  phase: Phase;
  campaign: number;
  timeLeft: number;
  speed: number;
  funds: number;
  scrap: number;
  margin: number;
  profit: number;
  badDebtPct: number;
  mutiny: number;
  collapse: number;
  balance: number;
  leader: Faction | null;
  heat: number;
  overheated: number;
  forging: ItemId | null;
  forgeProgress: number;
  autoForge: boolean;
  items: ItemRow[];
  subsidy: number;
  faulty: boolean;
  faultyLocked: number;
  rep: [number, number];
  audit: number;
  chest: [number, number];
  tethered: number;
  troubled: number;
  owed: number;
  collateralHeld: number;
  debts: DebtRow[];
  pylonsReady: number;
  pylonsActive: number;
  pylonNext: number;
  placing: Placing;
  route: RouteId;
  waypoints: number;
  cart: { pieces: number; stunned: boolean; homing: boolean };
  camera: CameraPreset;
  selected: SelectedUnit | null;
  tried: Tried;
  log: LogLine[];
  perf: PerfStats;
  settlement: Settlement | null;
}

const MAX_ROWS = 12;
const SEVERITY: Partial<Record<ContractStatus, number>> = { defaulted: 0, overdue: 1, lost: 2, active: 3 };

function debtRow(sim: Simulation, c: Simulation['eco']['contracts'][number]): DebtRow {
  const u = sim.war.unit(c.unitId);
  return {
    id: c.id, unitId: c.unitId, faction: c.faction, item: c.item, mode: c.mode, status: c.status,
    outstanding: c.outstanding, faulty: c.faulty, captain: u?.captain ?? false,
    holder: c.status === 'lost' ? 'Fallen in the field' : (u?.name ?? 'Unknown'),
  };
}

export interface SnapshotContext {
  phase: Phase;
  speed: number;
  placing: Placing;
  camera: CameraPreset;
  selected: number;
  tried: Tried;
  log: LogLine[];
  perf: PerfStats;
}

export function buildSnapshot(sim: Simulation, ctx: SnapshotContext): HudSnapshot {
  const { eco, war, salvage } = sim;
  const { good, bad, held } = eco.receivables();
  const { profit, margin } = eco.totals();
  const recallable = eco.contracts.filter(canRecall);
  const captainOf = (id: number): number => (war.unit(id)?.captain ? 0 : 1);
  const debts = [...recallable]
    .sort((a, b) => captainOf(a.unitId) - captainOf(b.unitId) || SEVERITY[a.status]! - SEVERITY[b.status]! || a.id - b.id)
    .slice(0, MAX_ROWS)
    .map((c) => debtRow(sim, c));
  const leader = war.leader();
  const u = war.unit(ctx.selected);
  const own = u ? eco.contract(u.contractId) : null;
  const ready = war.pylonReady.filter((t) => t <= 0).length;
  return {
    phase: ctx.phase,
    campaign: sim.campaign,
    timeLeft: Math.max(0, CAMPAIGN_SECONDS - sim.time),
    speed: ctx.speed,
    funds: eco.funds,
    scrap: eco.scrap,
    margin,
    profit,
    badDebtPct: eco.badDebtPct(),
    mutiny: eco.mutiny,
    collapse: eco.collapse,
    balance: war.balance,
    leader,
    heat: eco.heat,
    overheated: Math.max(0, eco.overheated),
    forging: eco.queue[0] ?? null,
    forgeProgress: eco.forgeProgress,
    autoForge: eco.autoForge,
    items: ITEM_IDS.map((id) => {
      const cost = eco.forgeCost(id);
      const queued = eco.queue.filter((q) => q === id).length;
      return {
        id, queued, stock: eco.stock[id], price: eco.terms[id].price, mode: eco.terms[id].mode,
        quote: [eco.quote(id, RIGHTEOUS, eco.faultyBatch && leader === RIGHTEOUS), eco.quote(id, DEMON, eco.faultyBatch && leader === DEMON)],
        demand: [...eco.demand[id]] as [number, number],
        bidding: eco.war[id] > 0,
        cost: cost.funds,
        oreBought: cost.bought,
        canForge: eco.funds >= cost.funds && eco.queue.length < 5 && eco.stock[id] + queued < MARKET.stockCap && eco.overheated <= 0,
      };
    }),
    subsidy: eco.subsidy,
    faulty: eco.faultyBatch,
    faultyLocked: eco.faultyLocked,
    rep: [eco.rep[0], eco.rep[1]],
    audit: eco.audit,
    chest: [eco.chest[0], eco.chest[1]],
    tethered: recallable.length,
    troubled: recallable.filter(isBad).length,
    owed: good + bad,
    collateralHeld: held,
    debts,
    pylonsReady: ready,
    pylonsActive: war.pylons.length,
    pylonNext: ready ? 0 : Math.min(...war.pylonReady),
    placing: ctx.placing,
    route: salvage.route,
    waypoints: salvage.custom.length,
    cart: { pieces: salvage.cart.pieces, stunned: salvage.cart.stun > 0, homing: salvage.cart.homing },
    camera: ctx.camera,
    selected: u
      ? {
          id: u.id, name: u.name, faction: u.faction, captain: u.captain, hp: u.hp / u.maxHp, morale: u.morale, gear: u.gear,
          contract: own && isOpen(own) && own.mode !== 'upfront' ? debtRow(sim, own) : null,
        }
      : null,
    tried: ctx.tried,
    log: ctx.log,
    perf: ctx.perf,
    settlement: sim.settlement,
  };
}

/** Minimal external store for useSyncExternalStore. */
export class HudStore {
  private current: HudSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(first: HudSnapshot) {
    this.current = first;
  }

  readonly get = (): HudSnapshot => this.current;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  publish(next: HudSnapshot): void {
    this.current = next;
    for (const l of this.listeners) l();
  }
}

// ------------------------------------------------------------------ window.__PAWN_FORGE__

/** Deterministic hooks for tests and the console. Same seed plus same calls gives the same campaign. */
export interface PawnForgeHooks {
  /** Current HUD snapshot, rebuilt on demand. */
  snapshot(): HudSnapshot;
  /** Pull one contract, or a group. Returns how many recalls started. */
  repo(target: number | 'all' | 'bad' | 'captain'): number;
  setFaulty(on: boolean): boolean;
  /** Reshape the battlefield to a named scenario, or to an exact War-Balance. */
  setWarBalance(target: Scenario | number): void;
  setCamera(preset: CameraPreset, cut?: boolean): void;
  setTerms(item: ItemId, patch: { price?: number; mode?: ContractMode }): void;
  setSubsidy(value: number): void;
  placePylon(x: number, z: number): boolean;
  /** Run the simulation forward in fixed steps, without waiting for real time. Skipping effects is faster. */
  advance(seconds: number, effects?: boolean): void;
  /** Advance until an event of this type fires. Returns false on timeout. */
  advanceUntil(event: string, limitSeconds: number): boolean;
  pause(on: boolean): void;
  /** Stops the clock and draws the next picture of a film, 1/30 s after the last. Call it again for the one after. */
  picture(): void;
  restart(seed?: number): void;
  settled(): EndingId | null;
  readonly step: number;
  readonly limits: { band: number; pylonRadius: number; campaignSeconds: number };
}

declare global {
  interface Window {
    __PAWN_FORGE__?: PawnForgeHooks;
  }
}

export function installHooks(hooks: Omit<PawnForgeHooks, 'step' | 'limits'>): () => void {
  const api: PawnForgeHooks = {
    ...hooks,
    step: SIM_DT,
    limits: { band: MARKET.band, pylonRadius: PYLON.radius, campaignSeconds: CAMPAIGN_SECONDS },
  };
  window.__PAWN_FORGE__ = api;
  return () => {
    if (window.__PAWN_FORGE__ === api) delete window.__PAWN_FORGE__;
  };
}
