import { memo } from 'react';
import { MARKET } from '../game/config';
import type { Game } from '../game/Game';
import type { HudSnapshot } from '../game/snapshot';
import { clock, money, pct } from './format';

export function TopBar({ hud, game }: { hud: HudSnapshot; game: Game }) {
  const badTone = hud.badDebtPct > MARKET.mutinyFrom ? 'bad' : hud.badDebtPct > MARKET.winBadDebt ? 'warn' : '';
  const heatTone = hud.overheated > 0 ? 'bad' : hud.heat > 80 ? 'warn' : '';
  return (
    <header className="topbar">
      <div className="cell funds">
        <span className="label">Funds</span>
        <strong>{money(hud.funds)}</strong>
        <span className="note">{hud.profit === 0 ? 'No trades yet' : `${pct(hud.margin * 100)} margin`}</span>
      </div>
      <div className={`cell ${badTone}`}>
        <span className="label">Bad debt</span>
        <strong>{pct(hud.badDebtPct)}</strong>
        <Meter value={hud.badDebtPct / 100} mark={MARKET.winBadDebt / 100} tone={badTone} />
      </div>
      <BalanceGauge balance={hud.balance} collapse={hud.collapse} mutiny={hud.mutiny} />
      <div className={`cell ${heatTone}`}>
        <span className="label">Furnace heat</span>
        <strong>{hud.overheated > 0 ? `Down ${Math.ceil(hud.overheated)} s` : `${Math.round(hud.heat)}°`}</strong>
        <Meter value={hud.heat / 100} mark={0.8} tone={heatTone || 'heat'} />
      </div>
      <div className={`cell timer ${hud.timeLeft < 25 ? 'warn' : ''}`}>
        <span className="label">Closing bell</span>
        <strong>{clock(hud.timeLeft)}</strong>
        <span className="note">Campaign {hud.campaign}</span>
      </div>
      <button
        type="button"
        className="repo-all"
        disabled={hud.tethered === 0}
        title="Pulls back every tethered item, including from customers who are paying"
        onClick={() => game.repo('all')}
      >
        Repo-All
        <span>{hud.tethered === 0 ? 'Nothing tethered' : `${hud.tethered} tethered`}</span>
      </button>
    </header>
  );
}

const Meter = memo(function Meter({ value, mark, tone }: { value: number; mark: number; tone: string }) {
  return (
    <span className={`meter ${tone}`}>
      <i style={{ transform: `scaleX(${Math.max(0, Math.min(1, value))})` }} />
      <b style={{ left: `${mark * 100}%` }} />
    </span>
  );
});

function BalanceGauge({ balance, collapse, mutiny }: { balance: number; collapse: number; mutiny: number }) {
  const at = (v: number): string => `${50 + v / 2}%`;
  const size = Math.abs(balance);
  const safe = size <= MARKET.band;
  const side = balance > 0 ? 'Righteous' : 'Demon';
  const reading = size < 3 ? 'Level' : `${side} +${Math.round(size)}`;
  const alarm = collapse > 0.01 ? `Market collapse ${pct(collapse * 100)}` : mutiny > 0.01 ? `Debt mutiny ${pct(mutiny * 100)}` : null;
  return (
    <div className="cell balance">
      <span className="label">
        War-Balance <em className={safe ? 'ok' : 'warn'}>{reading}</em>
      </span>
      <div className="gauge" role="meter" aria-label="War-Balance" aria-valuemin={-100} aria-valuemax={100} aria-valuenow={Math.round(balance)} aria-valuetext={reading}>
        <i className="danger" style={{ left: 0, width: at(-MARKET.collapseFrom) }} />
        <i className="danger right" style={{ right: 0, width: at(-MARKET.collapseFrom) }} />
        <i className="band" style={{ left: at(-MARKET.band), right: at(-MARKET.band) }} />
        <b style={{ left: at(balance) }} className={safe ? '' : 'out'} />
      </div>
      <span className={`note split ${alarm ? 'alarm' : ''}`}>
        <span className="demon">Demon</span>
        <span>{alarm ?? (safe ? 'Trading band' : 'Outside the band')}</span>
        <span className="righteous">Righteous</span>
      </span>
    </div>
  );
}
