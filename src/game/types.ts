export type Faction = 0 | 1;
export const RIGHTEOUS: Faction = 0;
export const DEMON: Faction = 1;
export const FACTIONS: readonly Faction[] = [RIGHTEOUS, DEMON];
export const FACTION_NAME = ['Righteous Sect', 'Demon Sect'] as const;
/** Righteous hold the +X end of the valley, matching the +100 end of the War-Balance gauge. */
export const SIDE = [1, -1] as const;

export type ItemId = 'blade' | 'talisman' | 'shield' | 'pill';
export const ITEM_IDS: readonly ItemId[] = ['blade', 'talisman', 'shield', 'pill'];

export type ContractMode = 'upfront' | 'lease' | 'collateral';

/**
 * active: paying, or not yet due. overdue: missed payments. defaulted: stopped paying.
 * lost: the holder fell, so the debt rides on the wreck until someone fetches it.
 * The rest are closed.
 */
export type ContractStatus =
  | 'active'
  | 'overdue'
  | 'defaulted'
  | 'lost'
  | 'settled'
  | 'repossessed'
  | 'written-off';

export interface Contract {
  id: number;
  unitId: number;
  faction: Faction;
  item: ItemId;
  mode: ContractMode;
  status: ContractStatus;
  faulty: boolean;
  /** Agreed price after subsidy and discounts. */
  principal: number;
  /** What the holder still owes, interest included. */
  outstanding: number;
  paid: number;
  /** Funds pledged by the sect and held in escrow by the stall. */
  collateral: number;
  age: number;
  missed: number;
  lostFor: number;
  /** Age at which a bad debtor quietly stops paying. Infinity for honest ones. */
  dodgeAt: number;
  recalling: boolean;
}

export type UnitState = 'advance' | 'fight' | 'stagger' | 'flee' | 'truce' | 'raid' | 'dead';

export interface Unit {
  id: number;
  faction: Faction;
  captain: boolean;
  name: string;
  active: boolean;
  state: UnitState;
  x: number;
  z: number;
  /** Previous step, for render interpolation. */
  px: number;
  pz: number;
  yaw: number;
  pyaw: number;
  kx: number;
  kz: number;
  hp: number;
  maxHp: number;
  morale: number;
  stagger: number;
  attackCd: number;
  /** 1 at the start of a swing, decays to 0. */
  swing: number;
  walk: number;
  flash: number;
  target: number;
  retarget: number;
  grudge: number;
  aggro: number;
  raid: number;
  gear: ItemId | null;
  gearLeft: number;
  contractId: number;
  faulty: boolean;
  fuse: number;
  deadFor: number;
  lane: number;
}

export type ScrapKind = 'blade' | 'shield' | 'ore';

export interface Drop {
  id: number;
  kind: ScrapKind;
  value: number;
  contractId: number;
  x: number;
  z: number;
  yaw: number;
  age: number;
}

export interface Pylon {
  slot: number;
  x: number;
  z: number;
  left: number;
  total: number;
}

export interface Recall {
  id: number;
  contractId: number;
  unitId: number;
  item: ItemId;
  phase: 'bite' | 'reel';
  t: number;
  fromWreck: boolean;
  goodStanding: boolean;
  x: number;
  y: number;
  z: number;
  px: number;
  py: number;
  pz: number;
  vx: number;
  vy: number;
  vz: number;
}

export type LogTone = 'plain' | 'good' | 'bad' | 'warn' | 'righteous' | 'demon';

export type SimEvent =
  | { t: 'hit'; x: number; z: number; heavy: boolean }
  | { t: 'parry'; x: number; z: number }
  | { t: 'death'; x: number; z: number; faction: Faction; captain: boolean }
  | { t: 'deliver'; unitId: number; item: ItemId; faulty: boolean }
  | { t: 'backlash'; x: number; z: number; r: number }
  | { t: 'snap'; x: number; z: number; r: number }
  | { t: 'yank'; x: number; z: number }
  | { t: 'reeled'; item: ItemId }
  | { t: 'pylon'; x: number; z: number; r: number; up: boolean }
  | { t: 'raid'; x: number; z: number }
  | { t: 'cartHit'; x: number; z: number }
  | { t: 'pickup'; x: number; z: number }
  | { t: 'unload' }
  | { t: 'forged'; item: ItemId }
  | { t: 'overheat' }
  | { t: 'audit' }
  | { t: 'surge'; faction: Faction }
  | { t: 'log'; tone: LogTone; text: string }
  | { t: 'ending' };

export type RouteId = 'rim' | 'midline' | 'deep' | 'custom';
export interface Point {
  x: number;
  z: number;
}

export type EndingId = 'merchant-win' | 'market-collapse' | 'debt-mutiny';
export type Scenario = 'even' | 'righteous-lead' | 'demon-lead' | 'bidding-war' | 'debt-crisis';
export type CameraPreset = 'overview' | 'stall' | 'lane';
