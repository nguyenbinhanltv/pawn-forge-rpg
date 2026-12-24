import type { ContractMode, ItemId, Point, RouteId } from './types';

/** Fixed simulation step. Rendering interpolates between steps. */
export const SIM_DT = 1 / 30;
export const CAMPAIGN_SECONDS = 300;

export const ARENA = {
  halfX: 27,
  minZ: -9.5,
  maxZ: 6.5,
  spawnX: 27,
  frontX: 20,
  stall: { x: 0, z: 13 },
  /** Raiders stop here, at the counter. */
  counter: { x: 0, z: 10.6 },
  dock: { x: 5.4, z: 10.4 },
} as const;

export interface ItemSpec {
  id: ItemId;
  name: string;
  effect: string;
  price: number;
  cost: number;
  scrap: number;
  forge: number;
  heat: number;
  lasts: number;
}

export const ITEMS: Record<ItemId, ItemSpec> = {
  blade: { id: 'blade', name: 'Rental Blade', effect: 'Hits 70% harder', price: 34, cost: 11, scrap: 2, forge: 1.5, heat: 3.6, lasts: 42 },
  talisman: { id: 'talisman', name: 'Faulty Parry-Talisman', effect: 'Parries 4 in 10, misfires now and then', price: 25, cost: 8, scrap: 1, forge: 1.3, heat: 2.8, lasts: 38 },
  shield: { id: 'shield', name: 'Collateral Greatshield', effect: 'Halves damage, draws the enemy', price: 52, cost: 18, scrap: 3, forge: 2.1, heat: 5, lasts: 46 },
  pill: { id: 'pill', name: 'Tainted Qi-Pill', effect: 'Heals and speeds up, then poisons', price: 20, cost: 6, scrap: 1, forge: 1.0, heat: 2.2, lasts: 15 },
};

export const MODES: Record<ContractMode, { label: string; terms: string }> = {
  upfront: { label: 'Upfront', terms: 'Paid in full. No tether, no debt, no repo.' },
  lease: { label: 'Lease', terms: '15% down, 135% in all over 20 s. Tethered.' },
  collateral: { label: 'Collateral', terms: '60% pledged, 145% due after 24 s. Tethered.' },
};

export const TERMS = {
  leaseDown: 0.15,
  leaseTotal: 1.35,
  leaseSeconds: 20,
  pledge: 0.6,
  collateralTotal: 1.45,
  collateralSeconds: 24,
  /** How much more a sect will pay when it can pay later. */
  appeal: { upfront: 1, lease: 1.22, collateral: 1.12 } as Record<ContractMode, number>,
  overdueAfter: 2.5,
  defaultAfter: 10,
  interestPerSecond: 0.025,
  writeOffAfter: 40,
} as const;

export const MARKET = {
  startFunds: 420,
  startStock: { blade: 5, talisman: 5, shield: 4, pill: 4 } as Record<ItemId, number>,
  startScrap: 10,
  startChest: 420,
  stockCap: 9,
  priceMin: 0.6,
  priceMax: 1.8,
  /** Above this the furnace is buying ore at a premium instead of using scrap. */
  boughtOreMarkup: 1.9,
  upkeep: 1.6,
  chestIncome: 6.4,
  killBounty: 3,
  /** War-Balance inside ±band is the active trading band. */
  band: 35,
  /** Seconds before the collapse and mutiny clocks start running. */
  grace: 45,
  collapseFrom: 60,
  mutinyFrom: 50,
  /** Goodwill in the denominator, so one bad debt on an empty book is not a crisis. */
  goodwill: 140,
  insolventAt: -60,
  winMargin: 0.4,
  winBadDebt: 40,
  faultyDiscount: 0.35,
  subsidyMax: 0.6,
} as const;

export const FURNACE = { cooling: 2.4, overheatSeconds: 9, repoHeat: 5, start: 30 } as const;

export const PYLON = { slots: 3, radius: 5, seconds: 13, recharge: 26, raidChance: 0.1 } as const;

export const REPO = {
  biteSeconds: 0.34,
  staggerSeconds: 1.7,
  fee: 0.25,
  refund: 0.4,
  snapRadius: 3.2,
} as const;

export const FORCES = {
  soldierCap: 22,
  startSoldiers: 16,
  reserves: 170,
  reinforceEvery: 2.1,
  soldier: { hp: 130, damage: 10, cooldown: 0.95, speed: 2.7, range: 1.65, radius: 0.55 },
  captain: { hp: 580, damage: 21, cooldown: 1.15, speed: 2.3, range: 2.15, radius: 0.85 },
  captainRespawn: 28,
  surgeEvery: 42,
  surgeSeconds: 14,
} as const;

export const CAPTAIN_NAMES = [
  ['White Cloud', 'Green Bamboo'],
  ['Blood Shadow', 'Black Fang'],
] as const;

export const ROUTES: Record<Exclude<RouteId, 'custom'>, { label: string; note: string; points: Point[] }> = {
  rim: { label: 'Rim', note: 'Safe, thin pickings', points: [{ x: 12, z: 6.2 }, { x: -12, z: 6.2 }] },
  midline: { label: 'Midline', note: 'Through the fighting', points: [{ x: 11, z: 2 }, { x: 0, z: -1 }, { x: -11, z: 2 }] },
  deep: { label: 'Deep', note: 'Richest, often raided', points: [{ x: 14, z: -3 }, { x: 0, z: -7 }, { x: -14, z: -3 }] },
};

export const CART = { speed: 4.6, reach: 1.1, detour: 5, capacity: 9 } as const;
export const MAX_UNITS = 72;
