import { useEffect, useRef, useState } from 'react';
import type { Settlement } from '../game/engine/Simulation';
import type { Game } from '../game/Game';
import { ENDINGS } from '../game/ledgerReport';
import { clock, money, pct } from './format';

export function SettlementModal({ settlement: s, game }: { settlement: Settlement; game: Game }) {
  const [saved, setSaved] = useState<string | null>(null);
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => next.current?.focus(), []);

  const { income, expense } = s.books;
  const lines: [string, number][] = [
    ['Upfront sales', income.sales],
    ['Lease payments', income.rent],
    ['Collateral contracts', income.collateral],
    ['Repo fees', income.fees],
    ['Redeemed wrecks', income.salvage],
    ['Forge materials', -expense.materials],
    ['Stall upkeep', -expense.upkeep],
    ['Refunds', -expense.refunds],
    ['Raids', -expense.raids],
    ['Audit fines', -expense.fines],
  ];
  const measures: [string, string][] = [
    ['Net margin', pct(s.margin * 100)],
    ['Debt recovered', pct(s.recovery * 100)],
    ['Collateral seized', money(s.books.seized)],
    ['Time in band', pct(s.inBandPct)],
    ['Bad debt', pct(s.badDebtPct)],
  ];
  const save = async (): Promise<void> => {
    const result = await game.exportLedger();
    setSaved(result === 'saved' ? 'Saved to docs/ledger-report.md' : 'Downloaded ledger-report.md');
  };

  return (
    <div className="veil">
      <section className={`settlement ${s.ending}`} role="dialog" aria-modal="true" aria-labelledby="settlement-title">
        <header>
          <p className="note">
            Campaign {s.campaign}, closed at {clock(s.seconds)}
          </p>
          <h1 id="settlement-title">{ENDINGS[s.ending].title}</h1>
          <p>{s.reason}</p>
          {s.ending === 'merchant-win' && (
            <span className="seal" aria-label={`Grade ${s.grade}`}>
              {s.grade}
            </span>
          )}
        </header>
        <dl className="measures">
          {measures.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <table>
          <tbody>
            {lines.map(([k, v]) => (
              <tr key={k}>
                <th scope="row">{k}</th>
                <td className={v < 0 ? 'out' : ''}>{Math.round(v) === 0 ? '0' : money(v)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Net profit</th>
              <td>{money(s.profit)}</td>
            </tr>
          </tfoot>
        </table>
        <footer>
          <button ref={next} type="button" className="primary" onClick={() => game.restart()}>
            Next campaign
          </button>
          <button type="button" className="ghost" onClick={() => void save()}>
            Export ledger
          </button>
          <span className="note" role="status">
            {saved}
          </span>
        </footer>
      </section>
    </div>
  );
}
