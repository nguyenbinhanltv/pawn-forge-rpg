import { FURNACE, ITEMS, MARKET, REPO, TERMS } from '../config';
import { FACTIONS, FACTION_NAME, ITEM_IDS, RIGHTEOUS } from '../types';
import type { Contract, ContractMode, Faction, ItemId, LogTone, Recall, SimEvent, Unit } from '../types';
import type { FactionSim } from './FactionSim';
import { clamp } from './Rng';
import type { Rng } from './Rng';

export interface Terms {
  /** Multiplier on list price. */
  price: number;
  mode: ContractMode;
}

export type Income = 'sales' | 'rent' | 'collateral' | 'fees' | 'salvage';
export type Expense = 'materials' | 'upkeep' | 'refunds' | 'raids' | 'fines';

export interface Books {
  income: Record<Income, number>;
  expense: Record<Expense, number>;
  /** Discount given away through the subsidy slider. Memo only: it is already missing from sales. */
  subsidy: number;
  lent: number;
  recovered: number;
  writtenOff: number;
  seized: number;
  contracts: number;
  repos: number;
  breaches: number;
  faultySold: number;
  backlashes: number;
  audits: number;
}

export type OfferResult = 'sold' | 'refused' | 'no-stock' | 'cannot-pay' | 'busy';

const OPEN: ReadonlySet<string> = new Set(['active', 'overdue', 'defaulted', 'lost']);
export const isOpen = (c: Contract): boolean => OPEN.has(c.status);
export const isBad = (c: Contract): boolean => c.status === 'overdue' || c.status === 'defaulted' || c.status === 'lost';
/** Tethered goods still belong to the stall, so they can be pulled back. */
export const canRecall = (c: Contract): boolean => c.mode !== 'upfront' && isOpen(c) && !c.recalling;

/** Everything money: terms, bids, contracts, debt, the furnace, reputation and repossession. */
export class EconomyEngine {
  funds: number = MARKET.startFunds;
  scrap: number = MARKET.startScrap;
  heat: number = FURNACE.start;
  overheated = 0;
  readonly stock: Record<ItemId, number> = { ...MARKET.startStock };
  readonly terms: Record<ItemId, Terms> = {
    blade: { price: 1, mode: 'lease' },
    talisman: { price: 1, mode: 'upfront' },
    shield: { price: 1, mode: 'collateral' },
    pill: { price: 1, mode: 'upfront' },
  };
  /** -1 all to the Demon Sect .. +1 all to the Righteous Sect, same direction as War-Balance. */
  subsidy = 0;
  faultyBatch = false;
  faultyLocked = 0;
  autoForge = true;
  readonly queue: ItemId[] = [];
  forgeProgress = 0;
  readonly chest: [number, number] = [MARKET.startChest, MARKET.startChest];
  readonly rep: [number, number] = [55, 55];
  audit = 0;
  readonly contracts: Contract[] = [];
  readonly recalls: Recall[] = [];
  /** Recent appetite per sect and item, 0..1. */
  readonly demand: Record<ItemId, [number, number]> = { blade: [0, 0], talisman: [0, 0], shield: [0, 0], pill: [0, 0] };
  readonly war: Record<ItemId, number> = { blade: 0, talisman: 0, shield: 0, pill: 0 };
  mutiny = 0;
  collapse = 0;
  readonly books: Books = {
    income: { sales: 0, rent: 0, collateral: 0, fees: 0, salvage: 0 },
    expense: { materials: 0, upkeep: 0, refunds: 0, raids: 0, fines: 0 },
    subsidy: 0, lent: 0, recovered: 0, writtenOff: 0, seized: 0, contracts: 0,
    repos: 0, breaches: 0, faultySold: 0, backlashes: 0, audits: 0,
  };

  private nextId = 1;
  private ledgerClock = 0;
  private readonly bidClock: [number, number] = [0.6, 1.1];
  private readonly rng: Rng;
  private readonly events: SimEvent[];
  /** Where tethers reel in to; set from the stall model's socket. */
  anchor = { x: 2.7, y: 5.5, z: 11.4 };

  constructor(rng: Rng, events: SimEvent[]) {
    this.rng = rng;
    this.events = events;
  }

  // ------------------------------------------------------------------ queries

  contract(id: number): Contract | null {
    return this.contracts.find((c) => c.id === id) ?? null;
  }

  receivables(): { good: number; bad: number; held: number } {
    let good = 0;
    let bad = 0;
    let held = 0;
    for (const c of this.contracts) {
      if (!isOpen(c)) continue;
      held += c.collateral;
      if (isBad(c)) bad += c.outstanding;
      else good += c.outstanding;
    }
    return { good, bad, held };
  }

  badDebtPct(): number {
    const { good, bad } = this.receivables();
    return (100 * bad) / (good + bad + MARKET.goodwill);
  }

  totals(): { income: number; expense: number; profit: number; margin: number } {
    const income = Object.values(this.books.income).reduce((a, b) => a + b, 0);
    const expense = Object.values(this.books.expense).reduce((a, b) => a + b, 0);
    return { income, expense, profit: income - expense, margin: income > 0 ? (income - expense) / income : 0 };
  }

  /** What one more of this item costs to make right now. */
  forgeCost(item: ItemId): { funds: number; scrap: number; bought: boolean } {
    const spec = ITEMS[item];
    const bought = this.scrap < spec.scrap;
    return { funds: Math.round(spec.cost * (bought ? MARKET.boughtOreMarkup : 1)), scrap: bought ? 0 : spec.scrap, bought };
  }

  /** Price a given sect would be quoted for an item right now. */
  quote(item: ItemId, faction: Faction, faulty = this.wouldBeFaulty(faction, null)): number {
    const list = ITEMS[item].price * this.terms[item].price * (this.war[item] > 0 ? 1.35 : 1);
    return list * (1 - this.discount(faction)) * (faulty ? 1 - MARKET.faultyDiscount : 1);
  }

  private discount(faction: Faction): number {
    const s = faction === RIGHTEOUS ? this.subsidy : -this.subsidy;
    return Math.max(0, s) * MARKET.subsidyMax;
  }

  /** The bad batch goes to whoever is winning. With no clear leader, nobody gets it. */
  private wouldBeFaulty(faction: Faction, leader: Faction | null): boolean {
    return this.faultyBatch && leader === faction;
  }

  // ------------------------------------------------------------------ commands

  setTerms(item: ItemId, patch: Partial<Terms>): void {
    const t = this.terms[item];
    if (patch.price !== undefined) t.price = clamp(patch.price, MARKET.priceMin, MARKET.priceMax);
    if (patch.mode !== undefined) t.mode = patch.mode;
  }

  setFaulty(on: boolean): boolean {
    if (on && this.faultyLocked > 0) return false;
    if (on !== this.faultyBatch) {
      this.faultyBatch = on;
      this.log(on ? 'warn' : 'plain', on ? 'Faulty batch loaded: the leading sect gets it at 35% off' : 'Faulty batch pulled from the counter');
    }
    return true;
  }

  forge(item: ItemId): boolean {
    const queued = this.queue.filter((q) => q === item).length;
    if (this.queue.length >= 5 || this.stock[item] + queued >= MARKET.stockCap) return false;
    const cost = this.forgeCost(item);
    if (this.funds < cost.funds) return false;
    this.spend('materials', cost.funds);
    this.scrap -= cost.scrap;
    this.queue.push(item);
    return true;
  }

  /** The merchant walks up to one fighter and makes the pitch in person. */
  offer(item: ItemId, u: Unit, sim: FactionSim): OfferResult {
    if (u.gear || u.state === 'dead') return 'busy';
    if (this.stock[item] <= 0) return 'no-stock';
    if (this.appeal(item, u, sim) + 0.25 < 1) return 'refused';
    return this.sell(item, u, sim) ? 'sold' : 'cannot-pay';
  }

  recall(id: number, sim: FactionSim): boolean {
    const c = this.contract(id);
    if (!c || !canRecall(c)) return false;
    const holder = c.status === 'lost' ? null : sim.unit(c.unitId);
    if (c.status !== 'lost' && !holder) return false;
    c.recalling = true;
    const from = holder ?? this.wreckOf?.(c.id) ?? { x: 0, z: 0 };
    this.recalls.push({
      id: this.nextId++, contractId: c.id, unitId: holder ? holder.id : -1, item: c.item,
      phase: 'bite', t: 0, fromWreck: !holder, goodStanding: c.status === 'active',
      x: from.x, y: 1, z: from.z, px: from.x, py: 1, pz: from.z, vx: 0, vy: 0, vz: 0,
    });
    return true;
  }

  /** `bad` recalls only what is overdue, defaulted or lying on the field. */
  recallAll(which: 'all' | 'bad', sim: FactionSim): number {
    let n = 0;
    for (const c of this.contracts) {
      if (which === 'bad' && !isBad(c)) continue;
      if (this.recall(c.id, sim)) n++;
    }
    if (n > 1) this.log('warn', `Winch engaged: ${n} tethers pulled at once`);
    return n;
  }

  /** Set by SalvageSystem's owner: where a lost contract's wreck lies, and how to remove it. */
  wreckOf: ((contractId: number) => { x: number; z: number } | null) | null = null;
  clearWreck: ((contractId: number) => void) | null = null;

  // ------------------------------------------------------------------ step

  step(dt: number, sim: FactionSim, time: number): void {
    this.runFurnace(dt);
    this.runBids(dt, sim);
    this.runRecalls(dt, sim);
    this.ledgerClock += dt;
    while (this.ledgerClock >= 0.25) {
      this.ledgerClock -= 0.25;
      this.runLedger(0.25, sim, time);
    }
  }

  private runFurnace(dt: number): void {
    this.heat = Math.max(0, this.heat - FURNACE.cooling * dt);
    if (this.overheated > 0) {
      this.overheated -= dt;
      this.heat = Math.max(40, this.heat - 4 * dt);
      return;
    }
    const job = this.queue[0];
    if (job) {
      // A hot furnace works faster, right up until it doesn't.
      this.forgeProgress += (dt * (0.6 + this.heat / 100)) / ITEMS[job].forge;
      if (this.forgeProgress >= 1) {
        this.forgeProgress = 0;
        this.queue.shift();
        this.stock[job] = Math.min(MARKET.stockCap, this.stock[job] + 1);
        this.events.push({ t: 'forged', item: job });
        this.addHeat(ITEMS[job].heat);
      }
    } else if (this.autoForge && this.heat < 78) {
      const low = ITEM_IDS.filter((i) => this.stock[i] < 4).sort((a, b) => this.stock[a] - this.stock[b])[0];
      if (low && this.funds > this.forgeCost(low).funds * 2) this.forge(low);
    }
  }

  addHeat(amount: number): void {
    this.heat += amount;
    if (this.heat < 100 || this.overheated > 0) return;
    this.heat = 100;
    this.overheated = FURNACE.overheatSeconds;
    this.queue.length = 0;
    this.forgeProgress = 0;
    this.events.push({ t: 'overheat' });
    this.log('bad', 'Furnace overheated: the queue is slag and the forge is down');
  }

  // ---- bids

  private appeal(item: ItemId, u: Unit, sim: FactionSim): number {
    const f = u.faction;
    const lead = f === RIGHTEOUS ? sim.balance : -sim.balance;
    const desperation = clamp(-lead / 60, 0, 1);
    const arrogance = Math.max(0, lead - MARKET.band) / 100;
    let need = 1.1 + 0.35 * desperation - 0.9 * arrogance;
    if (item === 'shield') need += 0.2 * desperation;
    if (item === 'pill') need += u.hp < u.maxHp * 0.55 ? 0.35 : -0.15;
    if (u.captain) need += 0.25;
    need *= 0.72 + this.rep[f] / 180;
    const price = this.quote(item, f, this.wouldBeFaulty(f, sim.leader())) / ITEMS[item].price;
    return (need * TERMS.appeal[this.terms[item].mode]) / price;
  }

  private runBids(dt: number, sim: FactionSim): void {
    for (const item of ITEM_IDS) {
      for (const f of FACTIONS) this.demand[item][f] = Math.max(0, this.demand[item][f] - dt * 0.09);
      this.war[item] = Math.max(0, this.war[item] - dt);
    }
    for (const f of FACTIONS) {
      this.bidClock[f] -= dt;
      if (this.bidClock[f] > 0) continue;
      // Subsidised troops queue up faster; the other side feels unwelcome.
      const favour = f === RIGHTEOUS ? this.subsidy : -this.subsidy;
      const eagerness = clamp(1 + favour * (favour > 0 ? 0.9 : 0.55), 0.4, 2);
      this.bidClock[f] = (1.35 / eagerness) * this.rng.range(0.8, 1.2);
      this.bid(f, sim);
    }
  }

  private bid(f: Faction, sim: FactionSim): void {
    let buyer: Unit | null = null;
    let best = -Infinity;
    for (const u of sim.units) {
      if (!u.active || u.faction !== f || u.gear || u.state === 'dead' || u.state === 'flee' || u.raid > 0) continue;
      const score = this.rng.next() * 3 + (u.captain ? 3 : 0) + (u.state === 'fight' ? 1 : 0) + (u.state === 'truce' ? 1.5 : 0);
      if (score > best) {
        best = score;
        buyer = u;
      }
    }
    if (!buyer) return;
    let pick: ItemId | null = null;
    let top = 1;
    for (const item of ITEM_IDS) {
      const a = this.appeal(item, buyer, sim) + this.rng.range(-0.18, 0.18);
      if (a <= 1) continue;
      this.demand[item][f] = Math.min(1, this.demand[item][f] + 0.22);
      this.checkBiddingWar(item);
      if (this.stock[item] > 0 && a > top) {
        top = a;
        pick = item;
      }
    }
    if (pick) this.sell(pick, buyer, sim);
  }

  private checkBiddingWar(item: ItemId): void {
    const [r, d] = this.demand[item];
    if (this.war[item] > 0 || this.stock[item] > 2 || r < 0.55 || d < 0.55) return;
    const quiet = ITEM_IDS.some((i) => this.war[i] > 0);
    this.war[item] = 10;
    if (!quiet) this.log('good', `Bidding war for the ${ITEMS[item].name}: price up 35%`);
  }

  private sell(item: ItemId, u: Unit, sim: FactionSim): boolean {
    const f = u.faction;
    const { mode } = this.terms[item];
    const faulty = this.wouldBeFaulty(f, sim.leader());
    const price = this.quote(item, f, faulty);
    const down = mode === 'upfront' ? price : mode === 'lease' ? price * TERMS.leaseDown : 0;
    const pledge = mode === 'collateral' ? price * TERMS.pledge : 0;
    if (this.chest[f] < down + pledge) return false;

    this.chest[f] -= down + pledge;
    if (down) this.earn(mode === 'upfront' ? 'sales' : 'rent', down);
    this.stock[item]--;
    const total = mode === 'upfront' ? price : price * (mode === 'lease' ? TERMS.leaseTotal : TERMS.collateralTotal);
    const lead = f === RIGHTEOUS ? sim.balance : -sim.balance;
    const dodgy = this.rng.chance(clamp(0.14 + Math.max(0, lead) / 400 + (50 - this.rep[f]) / 220, 0.05, 0.6) * (mode === 'collateral' ? 0.6 : 1));
    const c: Contract = {
      id: this.nextId++, unitId: u.id, faction: f, item, mode, faulty,
      status: mode === 'upfront' ? 'settled' : 'active',
      principal: price, outstanding: total - down, paid: down, collateral: pledge,
      age: 0, missed: 0, lostFor: 0, dodgeAt: dodgy ? this.rng.range(3, 11) : Infinity, recalling: false,
    };
    this.contracts.push(c);
    this.books.contracts++;
    if (mode !== 'upfront') this.books.lent += c.outstanding;
    const full = price / (1 - this.discount(f));
    this.books.subsidy += full - price;
    if (faulty) {
      this.books.faultySold++;
      this.addAudit(3);
    }
    this.rep[f] = Math.min(100, this.rep[f] + 0.35);
    sim.equip(u, item, c.id, faulty);
    this.events.push({ t: 'deliver', unitId: u.id, item, faulty });
    return true;
  }

  // ---- contracts

  private runLedger(dt: number, sim: FactionSim, time: number): void {
    const inBand = Math.abs(sim.balance) <= MARKET.band;
    for (const f of FACTIONS) {
      const held = f === RIGHTEOUS ? -sim.front : sim.front;
      this.chest[f] += MARKET.chestIncome * (inBand ? 1.25 : 0.85) * (1 + 0.3 * clamp(held / 12, -1, 1)) * dt;
      this.rep[f] += (50 - this.rep[f]) * 0.004 * dt;
    }
    this.spend('upkeep', MARKET.upkeep * dt);
    this.audit = Math.max(0, this.audit - 0.55 * dt);
    this.faultyLocked = Math.max(0, this.faultyLocked - dt);

    for (const c of this.contracts) {
      if (!isOpen(c) || c.recalling) continue;
      c.age += dt;
      if (c.status === 'lost') this.ageLost(c, dt);
      else if (c.mode === 'lease') this.runLease(c, dt, sim);
      else this.runCollateral(c, dt, sim);
    }
    // Closed paper leaves the active book; the totals live in `books`.
    if (this.contracts.length > 90) {
      for (let i = this.contracts.length - 1; i >= 0; i--) if (!isOpen(this.contracts[i])) this.contracts.splice(i, 1);
    }

    if (time < MARKET.grace) return;
    const bad = this.badDebtPct();
    this.mutiny = clamp(this.mutiny + (bad > MARKET.mutinyFrom ? dt * (0.02 + (bad - MARKET.mutinyFrom) / 900) : -dt * 0.09), 0, 1);
    const tilt = Math.abs(sim.balance);
    this.collapse = clamp(this.collapse + (tilt > MARKET.collapseFrom ? dt * (0.018 + (tilt - MARKET.collapseFrom) / 800) : -dt * 0.09), 0, 1);
  }

  private runLease(c: Contract, dt: number, sim: FactionSim): void {
    const inTruce = this.holderInTruce(c, sim);
    const dodging = c.age > c.dodgeAt && !inTruce;
    if (c.status === 'defaulted' && !inTruce) return;
    const due = ((c.principal * TERMS.leaseTotal) / TERMS.leaseSeconds) * dt * (inTruce ? 3 : 1) + (c.status === 'active' ? 0 : c.outstanding * 0.1 * dt);
    if (!dodging && this.collect(c, Math.min(due, c.outstanding), 'rent')) {
      if (c.status !== 'active' && !inTruce) c.status = 'active';
      c.missed = 0;
      if (c.outstanding <= 0.01) this.close(c, 'settled');
      return;
    }
    this.fallBehind(c, dt);
  }

  private runCollateral(c: Contract, dt: number, sim: FactionSim): void {
    if (c.status === 'active') {
      if (c.age < TERMS.collateralSeconds) return;
      if (c.age > c.dodgeAt || this.chest[c.faction] < c.outstanding) {
        this.seize(c);
        c.status = 'overdue';
        if (c.outstanding <= 0.01) this.close(c, 'settled');
        else this.log('bad', `${this.holderName(c, sim)} missed the ${ITEMS[c.item].name} payment. Collateral seized`);
        return;
      }
      this.chest[c.faction] += c.collateral;
      c.collateral = 0;
      this.collect(c, c.outstanding, 'collateral');
      this.close(c, 'settled');
      return;
    }
    if (this.holderInTruce(c, sim) && this.collect(c, Math.min(c.outstanding, c.principal * 0.2 * dt), 'collateral')) {
      if (c.outstanding <= 0.01) this.close(c, 'settled');
      return;
    }
    this.fallBehind(c, dt);
  }

  private fallBehind(c: Contract, dt: number): void {
    c.missed += dt;
    if (c.status === 'active' && c.missed > TERMS.overdueAfter) {
      c.status = 'overdue';
      this.log('warn', `${FACTION_NAME[c.faction]} is overdue on a ${ITEMS[c.item].name}`);
    } else if (c.status === 'overdue') {
      c.outstanding *= 1 + TERMS.interestPerSecond * dt;
      if (c.missed > TERMS.defaultAfter) c.status = 'defaulted';
    }
  }

  private ageLost(c: Contract, dt: number): void {
    c.lostFor += dt;
    if (c.lostFor > TERMS.writeOffAfter) this.writeOff(c);
  }

  writeOff(c: Contract): void {
    this.books.writtenOff += c.outstanding;
    this.close(c, 'written-off');
    this.clearWreck?.(c.id);
  }

  private close(c: Contract, status: ContractStatusClosed): void {
    c.status = status;
    c.outstanding = 0;
    if (c.collateral > 0) {
      this.chest[c.faction] += c.collateral;
      c.collateral = 0;
    }
  }

  private seize(c: Contract): void {
    if (c.collateral <= 0) return;
    const applied = c.collateral;
    this.earn('collateral', applied);
    this.books.seized += applied;
    c.paid += applied;
    c.outstanding = Math.max(0, c.outstanding - applied);
    c.collateral = 0;
  }

  private collect(c: Contract, amount: number, as: Income): boolean {
    if (this.chest[c.faction] < amount) return false;
    this.chest[c.faction] -= amount;
    c.outstanding -= amount;
    c.paid += amount;
    if (c.status !== 'active') this.books.recovered += amount;
    this.earn(as, amount);
    return true;
  }

  private holderInTruce(c: Contract, sim: FactionSim): boolean {
    return sim.pylons.length > 0 && sim.unit(c.unitId)?.state === 'truce';
  }

  private holderName(c: Contract, sim: FactionSim): string {
    return sim.unit(c.unitId)?.name ?? FACTION_NAME[c.faction];
  }

  /** The holder died or wore the item out. Returns true when a debt now rides on the wreck. */
  gearLost(contractId: number): boolean {
    const c = this.contract(contractId);
    if (!c || !isOpen(c) || c.recalling) return false;
    this.seize(c);
    if (c.outstanding <= 0.01) {
      this.close(c, 'settled');
      return false;
    }
    c.status = 'lost';
    c.unitId = -1;
    c.lostFor = 0;
    return true;
  }

  /** The runner brought the wreck home: the sect pays to have its fallen's weapon back. */
  redeemWreck(contractId: number): void {
    const c = this.contract(contractId);
    if (!c || c.status !== 'lost' || c.recalling) return;
    const paid = Math.min(this.chest[c.faction], c.outstanding * 0.55);
    this.chest[c.faction] -= paid;
    this.earn('salvage', paid);
    this.books.recovered += c.outstanding;
    this.close(c, 'settled');
  }

  // ---- repossession

  private runRecalls(dt: number, sim: FactionSim): void {
    const refunded = this.books.expense.refunds;
    const breached = this.books.breaches;
    for (let i = this.recalls.length - 1; i >= 0; i--) {
      const r = this.recalls[i];
      r.t += dt;
      r.px = r.x;
      r.py = r.y;
      r.pz = r.z;
      if (r.phase === 'bite') {
        const u = r.unitId >= 0 ? sim.unit(r.unitId) : null;
        if (u) {
          r.x = u.x;
          r.z = u.z;
          r.y = 1.1;
          u.kx *= 0.7;
          u.kz *= 0.7;
        }
        if (r.t >= REPO.biteSeconds) this.yank(r, u, sim);
        continue;
      }
      // Reeling: a stiff spring towards the winch, with drag so it does not orbit.
      const dx = this.anchor.x - r.x;
      const dy = this.anchor.y - r.y;
      const dz = this.anchor.z - r.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const pull = 46 + 30 * r.t;
      r.vx += ((dx / d) * pull - r.vx * 1.6) * dt;
      r.vy += ((dy / d) * pull - r.vy * 1.6 - 7) * dt;
      r.vz += ((dz / d) * pull - r.vz * 1.6) * dt;
      r.x += r.vx * dt;
      r.y = Math.max(0.3, r.y + r.vy * dt);
      r.z += r.vz * dt;
      if (d < 1.3 || r.t > 3) {
        this.recalls.splice(i, 1);
        if (r.fromWreck) this.scrap += 2;
        else this.stock[r.item] = Math.min(MARKET.stockCap, this.stock[r.item] + 1);
        this.events.push({ t: 'reeled', item: r.item });
      }
    }
    // One line per pull, or Repo-All would flush everything else out of the feed.
    const n = this.books.breaches - breached;
    if (n) this.log('warn', `Broke ${n === 1 ? 'a paid-up contract' : `${n} paid-up contracts`}: ${Math.round(this.books.expense.refunds - refunded)} refunded`);
  }

  private yank(r: Recall, u: Unit | null, sim: FactionSim): void {
    const c = this.contract(r.contractId);
    r.phase = 'reel';
    r.t = 0;
    r.vy = 6;
    this.books.repos++;
    this.addHeat(FURNACE.repoHeat);
    this.events.push({ t: 'yank', x: r.x, z: r.z });
    if (u && c && u.contractId === c.id) {
      sim.disarm(u);
      sim.push(u, this.anchor.x - u.x, this.anchor.z - u.z, 7.5);
      u.stagger = REPO.staggerSeconds * (u.captain ? 0.75 : 1);
      u.morale -= 26;
      u.flash = 1;
    } else if (u === null && r.unitId >= 0) {
      // Fell between the hook biting and the pull: we get the wreck instead.
      r.fromWreck = true;
    }
    if (!c) return;
    const f = c.faction;
    if (r.goodStanding) {
      const refund = Math.min(this.funds, c.paid * REPO.refund);
      this.spend('refunds', refund);
      this.chest[f] += refund;
      this.rep[f] = Math.max(0, this.rep[f] - 5);
      this.books.breaches++;
      this.close(c, 'repossessed');
    } else if (r.fromWreck) {
      this.books.recovered += c.outstanding * 0.4;
      this.books.writtenOff += c.outstanding * 0.6;
      this.close(c, 'repossessed');
      this.clearWreck?.(c.id);
    } else {
      this.seize(c);
      const fee = Math.min(this.chest[f], c.principal * REPO.fee);
      this.chest[f] -= fee;
      this.earn('fees', fee);
      this.books.recovered += c.outstanding;
      this.rep[f] = Math.max(0, this.rep[f] - 0.8);
      this.close(c, 'repossessed');
    }
    // A hot winch, or an angry customer, can snap the chain into the crowd.
    const snap = 0.08 + (this.heat > 80 ? 0.22 : 0) + (r.goodStanding ? 0.14 : 0);
    if (!r.fromWreck && this.rng.chance(snap)) {
      this.events.push({ t: 'snap', x: r.x, z: r.z, r: REPO.snapRadius });
      this.log('bad', 'A tether snapped and lashed the crowd');
      sim.shockwave(r.x, r.z, REPO.snapRadius, 14, 1.3, null);
    }
  }

  // ---- sabotage, audits, raids

  /** A faulty item blew up in its owner's hands. */
  backlash(u: Unit, sim: FactionSim): void {
    const item = u.gear;
    const c = this.contract(u.contractId);
    this.books.backlashes++;
    const f = u.faction;
    if (c && isOpen(c)) {
      // Nobody keeps paying for a bomb. The pledge goes back and the rest is a loss.
      this.books.writtenOff += c.outstanding;
      this.close(c, 'written-off');
    }
    sim.disarm(u);
    this.events.push({ t: 'backlash', x: u.x, z: u.z, r: 3.8 });
    this.addAudit(5);
    const traced = this.rng.chance(0.12 + this.audit / 160);
    this.rep[f] = Math.max(0, this.rep[f] - (traced ? 9 : 1.5));
    this.log(traced ? 'bad' : 'good', `${item ? ITEMS[item].name : 'Faulty goods'} blew up among the ${f === RIGHTEOUS ? 'Righteous' : 'Demons'}${traced ? ' and was traced to you' : ''}`);
    sim.shockwave(u.x, u.z, 3.8, 34, 1.9, f);
  }

  private addAudit(amount: number): void {
    this.audit += amount;
    if (this.audit < 100) return;
    const fine = Math.max(60, this.funds * 0.22);
    this.spend('fines', fine);
    this.audit = 45;
    this.books.audits++;
    this.faultyBatch = false;
    this.faultyLocked = 25;
    for (const f of FACTIONS) this.rep[f] = Math.max(0, this.rep[f] - 6);
    this.events.push({ t: 'audit' });
    this.log('bad', `Audit: fined ${Math.round(fine)}, and the faulty batch is impounded`);
  }

  raided(u: Unit): void {
    const loss = Math.min(Math.max(0, this.funds), 4);
    this.spend('raids', loss);
    this.events.push({ t: 'raid', x: u.x, z: u.z });
  }

  bounty(killerSide: Faction): void {
    this.chest[killerSide] += MARKET.killBounty;
  }

  // ---- books

  earn(as: Income, amount: number): void {
    this.funds += amount;
    this.books.income[as] += amount;
  }

  spend(as: Expense, amount: number): void {
    this.funds -= amount;
    this.books.expense[as] += amount;
  }

  log(tone: LogTone, text: string): void {
    this.events.push({ t: 'log', tone, text });
  }
}

type ContractStatusClosed = 'settled' | 'repossessed' | 'written-off';
