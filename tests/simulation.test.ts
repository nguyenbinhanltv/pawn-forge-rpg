import { describe, expect, test } from 'vitest';
import { MARKET, SIM_DT } from '../src/game/config';
import { canRecall, isBad } from '../src/game/engine/EconomyEngine';
import { Simulation } from '../src/game/engine/Simulation';
import type { SimEvent } from '../src/game/types';

const run = (s: Simulation, seconds: number, each?: (e: SimEvent) => void): void => {
  for (let i = 0; i < seconds / SIM_DT && !s.ended; i++) {
    s.step();
    if (each) s.events.forEach(each);
    s.events.length = 0;
  }
};

/** Plays the way the game asks you to: subsidise the weak, sabotage the strong, chase debts. */
const playSteward = (s: Simulation): void => {
  while (!s.ended) {
    run(s, 1);
    const b = s.war.balance;
    s.eco.subsidy = Math.max(-1, Math.min(1, -b / 45));
    s.eco.setFaulty(Math.abs(b) > 45 && s.eco.audit < 75);
    const late = s.eco.contracts.find((c) => isBad(c) && canRecall(c) && (c.status !== 'lost' || s.eco.badDebtPct() > 35));
    if (late && s.eco.heat < 85) s.eco.recall(late.id, s.war);
    if (Math.abs(b) > 50) s.war.placePylon(s.war.front, -1);
  }
};

describe('campaign', () => {
  test('is deterministic for a seed', () => {
    const [a, b] = [new Simulation(42), new Simulation(42)];
    run(a, 90);
    run(b, 90);
    expect(a.time).toBeGreaterThan(80);
    expect(a.eco.funds).toBe(b.eco.funds);
    expect(a.war.balance).toBe(b.war.balance);
    expect(a.war.units).toEqual(b.war.units);
  });

  test('rewards tending the book and punishes neglect', () => {
    const seeds = [77, 154, 231, 308, 385, 462, 539, 616];
    const wins = { idle: 0, steward: 0 };
    for (const seed of seeds) {
      const idle = new Simulation(seed);
      run(idle, 400);
      if (idle.settlement?.ending === 'merchant-win') wins.idle++;
      const steward = new Simulation(seed);
      playSteward(steward);
      if (steward.settlement?.ending === 'merchant-win') wins.steward++;
    }
    expect(wins.steward).toBeGreaterThanOrEqual(5);
    expect(wins.idle).toBeLessThanOrEqual(2);
    // Sixteen whole campaigns, so give a busy machine time.
  }, 30_000);

  test('reaches market collapse when one sect is left to run away', () => {
    const s = new Simulation(5);
    run(s, MARKET.grace);
    s.eco.subsidy = 1;
    s.applyScenario('righteous-lead');
    while (!s.ended) {
      run(s, 5);
      if (s.war.balance < 70) s.applyScenario('righteous-lead');
    }
    expect(s.settlement?.ending).toBe('market-collapse');
  });

  test('reaches debt mutiny when bad paper is left to rot', () => {
    const s = new Simulation(9);
    for (const i of ['blade', 'talisman', 'shield', 'pill'] as const) s.eco.setTerms(i, { mode: 'lease' });
    while (!s.ended) {
      run(s, 4);
      s.war.forceBalance(0);
      s.applyScenario('debt-crisis');
    }
    expect(s.settlement?.ending).toBe('debt-mutiny');
  });
});

describe('books', () => {
  test('funds always equal opening funds plus income less expense', () => {
    const s = new Simulation(11);
    run(s, 60);
    s.eco.recallAll('all', s.war);
    run(s, 30);
    const { income, expense } = s.eco.totals();
    expect(s.eco.funds).toBeCloseTo(MARKET.startFunds + income - expense, 6);
  });

  test('nobody owes a negative amount and closed contracts owe nothing', () => {
    const s = new Simulation(13);
    run(s, 80);
    for (const c of s.eco.contracts) {
      expect(c.outstanding).toBeGreaterThanOrEqual(-0.02);
      if (c.status === 'settled' && c.mode !== 'upfront') expect(c.outstanding).toBe(0);
    }
  });
});

describe('repo', () => {
  test('disarms and staggers the holder, then returns the item to stock', () => {
    const s = new Simulation(21);
    let target = null;
    while (!target) {
      run(s, 0.5);
      target = s.eco.contracts.find((c) => canRecall(c) && c.status !== 'lost' && s.war.unit(c.unitId)) ?? null;
    }
    const holder = s.war.unit(target.unitId)!;
    const seen: string[] = [];
    expect(s.eco.recall(target.id, s.war)).toBe(true);
    expect(s.eco.recall(target.id, s.war)).toBe(false);
    run(s, 0.5, (e) => seen.push(e.t));
    expect(seen).toContain('yank');
    expect(target.status).toBe('repossessed');
    expect(holder.contractId).not.toBe(target.id);
    if (holder.state !== 'dead') expect(holder.stagger).toBeGreaterThan(0);
    run(s, 3, (e) => seen.push(e.t));
    expect(seen).toContain('reeled');
  });

  test('pulling a paid-up lease costs reputation and a refund', () => {
    const s = new Simulation(22);
    run(s, 6);
    const c = s.eco.contracts.find((k) => k.mode === 'lease' && k.status === 'active' && s.war.unit(k.unitId))!;
    const before = s.eco.rep[c.faction];
    s.eco.recall(c.id, s.war);
    run(s, 0.6);
    expect(s.eco.books.breaches).toBe(1);
    expect(s.eco.books.expense.refunds).toBeGreaterThan(0);
    expect(s.eco.rep[c.faction]).toBeLessThan(before);
  });
});

describe('sabotage', () => {
  test('sells faulty goods only to the leading sect, and they blow up', () => {
    const s = new Simulation(31);
    run(s, 5);
    s.applyScenario('demon-lead');
    s.eco.setFaulty(true);
    let backlash = 0;
    const known = new Set(s.eco.contracts.map((c) => c.id));
    for (let i = 0; i < 25 && s.war.leader() === 1; i++) {
      run(s, 1, (e) => {
        if (e.t === 'backlash') backlash++;
      });
      for (const c of s.eco.contracts) {
        if (known.has(c.id)) continue;
        known.add(c.id);
        if (c.faulty) expect(c.faction).toBe(1);
      }
    }
    expect(s.eco.books.faultySold).toBeGreaterThan(0);
    expect(backlash).toBeGreaterThan(0);
    expect(s.eco.audit).toBeGreaterThan(0);
  });
});

describe('pylon', () => {
  test('stops the fighting inside, then expires', () => {
    const s = new Simulation(41);
    run(s, 12);
    expect(s.war.placePylon(0, -1)).toBe(true);
    run(s, 2);
    const inside = s.war.units.filter((u) => u.active && u.state !== 'dead' && s.war.inTruce(u.x, u.z));
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.every((u) => u.state === 'truce' || u.state === 'stagger')).toBe(true);
    run(s, 14);
    expect(s.war.pylons.length).toBe(0);
  });
});
