import { CAMPAIGN_SECONDS, MARKET, SIM_DT } from '../config';
import { FACTIONS, ITEM_IDS } from '../types';
import type { EndingId, ItemId, Scenario, SimEvent } from '../types';
import { SalvageSystem } from '../world/SalvageSystem';
import { EconomyEngine, isOpen } from './EconomyEngine';
import type { Books } from './EconomyEngine';
import { FactionSim } from './FactionSim';
import { clamp, Rng } from './Rng';

export interface Settlement {
  campaign: number;
  seed: number;
  ending: EndingId;
  reason: string;
  grade: string;
  seconds: number;
  funds: number;
  income: number;
  expense: number;
  profit: number;
  margin: number;
  badDebtPct: number;
  /** Share of troubled debt that came back. */
  recovery: number;
  collateralHeld: number;
  inBandPct: number;
  balance: number;
  reputation: { orthodox: number; demonic: number; audit: number };
  losses: [number, number];
  scrap: number;
  books: Books;
}

/** One campaign. Pure logic: same seed plus same commands gives the same result. */
export class Simulation {
  readonly events: SimEvent[] = [];
  readonly war: FactionSim;
  readonly eco: EconomyEngine;
  readonly salvage: SalvageSystem;
  readonly seed: number;
  readonly campaign: number;
  time = 0;
  inBand = 0;
  private lastCall = false;
  settlement: Settlement | null = null;

  constructor(seed: number, campaign = 1) {
    this.seed = seed;
    this.campaign = campaign;
    const rng = new Rng(seed);
    const eco = new EconomyEngine(rng, this.events);
    const salvage = new SalvageSystem(rng, this.events);
    this.eco = eco;
    this.salvage = salvage;
    this.war = new FactionSim(rng, this.events, {
      onGearLost: (u, item, contractId) => {
        const owed = eco.gearLost(contractId);
        salvage.dropGear(item, u.x, u.z, owed ? contractId : -1);
      },
      onDeath: (u, killer) => {
        if (killer) eco.bounty(killer.faction);
        salvage.dropOre(u.x, u.z);
      },
      onBacklash: (u) => eco.backlash(u, this.war),
      onRaidHit: (u) => eco.raided(u),
      standing: (f) => eco.rep[f],
    });
    eco.wreckOf = (id) => salvage.wreckOf(id) ?? (salvage.cart.wrecks.includes(id) ? salvage.cart : null);
    eco.clearWreck = (id) => salvage.clearWreck(id);
  }

  get ended(): boolean {
    return this.settlement !== null;
  }

  step(): void {
    if (this.settlement) return;
    this.time += SIM_DT;
    this.war.step(SIM_DT, this.time);
    this.eco.step(SIM_DT, this.war, this.time);
    this.salvage.step(SIM_DT, this.war, this.eco);
    if (Math.abs(this.war.balance) <= MARKET.band) this.inBand += SIM_DT;
    if (!this.lastCall && this.time > CAMPAIGN_SECONDS - 25) {
      this.lastCall = true;
      this.eco.log('warn', `25 seconds to the closing bell. Get bad debt under ${MARKET.winBadDebt}%`);
    }
    this.checkEnding();
  }

  offer(item: ItemId, unitId: number): string {
    const u = this.war.unit(unitId);
    return u ? this.eco.offer(item, u, this.war) : 'busy';
  }

  applyScenario(name: Scenario): void {
    const { war, eco } = this;
    if (name === 'righteous-lead') war.forceBalance(72);
    else if (name === 'demon-lead') war.forceBalance(-72);
    else war.forceBalance(0);
    if (name === 'bidding-war') {
      eco.chest[0] = eco.chest[1] = 1400;
      eco.rep[0] = eco.rep[1] = 80;
      for (const i of ITEM_IDS) {
        eco.stock[i] = 6;
        eco.demand[i] = [0.9, 0.9];
      }
    }
    if (name === 'debt-crisis') {
      // Both war chests are looted, so nobody can pay and everybody still owes.
      for (const f of FACTIONS) eco.chest[f] = 0;
      for (const c of eco.contracts) if (isOpen(c) && c.status === 'active' && c.mode !== 'upfront') c.dodgeAt = 0;
    }
  }

  private checkEnding(): void {
    const { eco, war } = this;
    const wiped = FACTIONS.find((f) => war.alive(f) <= 2 && this.time > 5);
    if (eco.funds <= MARKET.insolventAt) return this.settle('market-collapse', 'The stall ran out of funds and the creditors took the anvil.');
    if (wiped !== undefined) return this.settle('market-collapse', `The ${wiped === 0 ? 'Righteous' : 'Demon'} Sect was wiped out. Nobody left to sell to.`);
    if (eco.collapse >= 1) return this.settle('market-collapse', `The ${war.balance > 0 ? 'Righteous' : 'Demon'} Sect ran away with the war, and the winner takes what it wants for free.`);
    if (eco.mutiny >= 1) return this.settle('debt-mutiny', 'Half the book was bad for too long. The debtors tore up their contracts and came for the stall.');
    if (this.time < CAMPAIGN_SECONDS) return;
    const { margin } = eco.totals();
    const bad = eco.badDebtPct();
    if (bad > MARKET.winBadDebt) this.settle('debt-mutiny', `The campaign closed with ${bad.toFixed(0)}% of the book in bad debt. The debtors kept the weapons.`);
    else if (margin < MARKET.winMargin) this.settle('market-collapse', `The war ended with a ${(margin * 100).toFixed(0)}% margin. The stall could not cover its next season.`);
    else this.settle('merchant-win', 'Both sects still stand, both still owe you, and the ledger closes in the black.');
  }

  private settle(ending: EndingId, reason: string): void {
    const { eco, war } = this;
    const { income, expense, profit, margin } = eco.totals();
    const { bad, held } = eco.receivables();
    const { recovered, writtenOff } = eco.books;
    const troubled = recovered + writtenOff + bad;
    const recovery = troubled > 0 ? recovered / troubled : 1;
    const inBandPct = (100 * this.inBand) / Math.max(1, this.time);
    const score = clamp(margin / 0.6, 0, 1) * 45 + recovery * 25 + (inBandPct / 100) * 30;
    const grade = ending !== 'merchant-win' ? 'F' : score >= 82 ? 'S' : score >= 70 ? 'A' : score >= 56 ? 'B' : 'C';
    this.settlement = {
      campaign: this.campaign, seed: this.seed, ending, reason, grade, seconds: this.time,
      funds: eco.funds, income, expense, profit, margin, badDebtPct: eco.badDebtPct(), recovery,
      collateralHeld: held, inBandPct, balance: war.balance,
      reputation: { orthodox: eco.rep[0], demonic: eco.rep[1], audit: eco.audit },
      losses: [war.armies[0].losses, war.armies[1].losses],
      scrap: this.salvage.delivered, books: structuredClone(eco.books),
    };
    this.events.push({ t: 'ending' });
  }
}
