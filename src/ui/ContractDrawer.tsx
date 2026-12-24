import { useState } from 'react';
import { ITEMS, MARKET, MODES, ROUTES } from '../game/config';
import type { Game } from '../game/Game';
import type { DebtRow, HudSnapshot, ItemRow, SelectedUnit } from '../game/snapshot';
import { ITEM_IDS } from '../game/types';
import type { ContractMode, ContractStatus, ItemId } from '../game/types';
import { money, pct, sectClass } from './format';

const MODE_IDS = Object.keys(MODES) as ContractMode[];
const STATUS: Partial<Record<ContractStatus, string>> = { active: 'Paying', overdue: 'Overdue', defaulted: 'Defaulted', lost: 'Wreck' };
const REFUSAL: Record<string, string> = {
  refused: 'Not at that price',
  'no-stock': 'Out of stock',
  'cannot-pay': 'Their sect cannot pay',
  busy: 'Already armed',
};

interface Props {
  hud: HudSnapshot;
  game: Game;
  open: boolean;
  onToggle: () => void;
}

export function ContractDrawer({ hud, game, open, onToggle }: Props) {
  return (
    <aside className={`drawer ${open ? '' : 'closed'}`} aria-label="Contracts and sabotage">
      <button type="button" className="drawer-tab" aria-expanded={open} onClick={onToggle}>
        {open ? 'Close ledger' : 'Open ledger'}
      </button>
      {open && (
        <div className="drawer-body">
          <section>
            <h2>
              Goods
              <label className="check">
                <input type="checkbox" checked={hud.autoForge} onChange={(e) => game.setAutoForge(e.target.checked)} />
                Restock automatically
              </label>
              <small>{hud.scrap} scrap</small>
            </h2>
            {hud.items.map((item) => (
              <Goods key={item.id} item={item} game={game} forging={hud.forging === item.id ? hud.forgeProgress : 0} />
            ))}
          </section>

          <section>
            <h2>
              Subsidy <small>{subsidyText(hud.subsidy)}</small>
            </h2>
            <div className="tilt">
              <span className="demon">Demon</span>
              <input
                className="subsidy"
                type="range"
                min={-100}
                max={100}
                step={5}
                value={Math.round(hud.subsidy * 100)}
                aria-label="Subsidy, Demon Sect to Righteous Sect"
                aria-valuetext={subsidyText(hud.subsidy)}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  game.setSubsidy(Math.abs(v) < 8 ? 0 : v / 100);
                }}
              />
              <span className="righteous">Righteous</span>
            </div>
          </section>

          <Sabotage hud={hud} game={game} />
          <Field hud={hud} game={game} />
          <Debtors hud={hud} game={game} />
        </div>
      )}
    </aside>
  );
}

function subsidyText(s: number): string {
  if (Math.abs(s) < 0.01) return 'None';
  return `${pct(Math.abs(s) * MARKET.subsidyMax * 100)} off for the ${s > 0 ? 'Righteous' : 'Demon'} Sect`;
}

function Goods({ item, game, forging }: { item: ItemRow; game: Game; forging: number }) {
  const spec = ITEMS[item.id];
  const [r, d] = item.quote;
  return (
    <div className="goods" title={spec.effect}>
      <div className="goods-head">
        <span className="goods-name">{spec.name}</span>
        {item.bidding && <span className="tag" title="Bidding war: both sects want it and stock is low">+35%</span>}
        <span className={`stock ${item.stock === 0 ? 'out' : ''}`}>
          {item.stock === 0 ? 'Out' : `×${item.stock}`}
          {item.queued > 0 && <small> +{item.queued}</small>}
        </span>
        <button type="button" className="forge" disabled={!item.canForge} title={item.oreBought ? 'No scrap left, so the ore is bought in' : `Uses ${spec.scrap} scrap`} onClick={() => game.forge(item.id)}>
          <i style={{ transform: `scaleX(${forging})` }} />
          <span>Forge {item.cost}</span>
        </button>
      </div>
      <div className="goods-terms">
        <div className="segments" role="group" aria-label={`${spec.name} contract`}>
          {MODE_IDS.map((mode) => (
            <button key={mode} type="button" aria-pressed={item.mode === mode} title={MODES[mode].terms} onClick={() => game.setTerms(item.id, { mode })}>
              {MODES[mode].label}
            </button>
          ))}
        </div>
        <input
          type="range"
          min={MARKET.priceMin * 100}
          max={MARKET.priceMax * 100}
          step={5}
          value={Math.round(item.price * 100)}
          aria-label={`${spec.name} price`}
          aria-valuetext={`${money(spec.price * item.price)}, ${pct(item.price * 100)} of list`}
          onChange={(e) => game.setTerms(item.id, { price: Number(e.target.value) / 100 })}
        />
        <span className="quotes">
          <Quote value={d} demand={item.demand[1]} sect="demon" />
          <Quote value={r} demand={item.demand[0]} sect="righteous" />
        </span>
      </div>
    </div>
  );
}

function Quote({ value, demand, sect }: { value: number; demand: number; sect: 'righteous' | 'demon' }) {
  return (
    <span className={`quote ${sect}`} title={`${sect === 'demon' ? 'Demon' : 'Righteous'} price. The bar shows how keen they are.`}>
      {money(value)}
      <i style={{ transform: `scaleX(${demand})` }} />
    </span>
  );
}

function Sabotage({ hud, game }: { hud: HudSnapshot; game: Game }) {
  const target = hud.leader === null ? 'Nobody leads, so nobody gets it' : `Goes to the ${hud.leader === 0 ? 'Righteous' : 'Demon'} Sect at 35% off`;
  const note = hud.faultyLocked > 0 ? `Impounded for ${Math.ceil(hud.faultyLocked)} s` : hud.faulty ? target : 'Sell the leading sect goods that blow up';
  return (
    <section>
      <div className="row">
        <div>
          <h2>Faulty batch</h2>
          <p className="note">{note}</p>
        </div>
        <button type="button" role="switch" aria-checked={hud.faulty} aria-label="Faulty batch" className="switch" disabled={hud.faultyLocked > 0} onClick={() => game.toggleFaulty()}>
          <i />
        </button>
      </div>
      <dl className="standing">
        <Standing label="Orthodox" value={hud.rep[0]} tone="righteous" />
        <Standing label="Demonic" value={hud.rep[1]} tone="demon" />
        <Standing label="Audit heat" value={hud.audit} tone="audit" />
      </dl>
    </section>
  );
}

function Standing({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className={tone}>
      <dt>{label}</dt>
      <dd>{Math.round(value)}</dd>
      <span className="meter">
        <i style={{ transform: `scaleX(${Math.min(1, value / 100)})` }} />
      </span>
    </div>
  );
}

function Field({ hud, game }: { hud: HudSnapshot; game: Game }) {
  const placing = hud.placing === 'pylon';
  const drawing = hud.placing === 'route';
  const pylonNote = placing ? 'Click the field to set it down' : hud.pylonsReady ? `${hud.pylonsReady} ready. Truce inside, trouble after` : `Next in ${Math.ceil(hud.pylonNext)} s`;
  const runner = hud.cart.stunned ? 'Runner is down' : `Runner carries ${hud.cart.pieces} of 9`;
  return (
    <section>
      <div className="row">
        <div>
          <h2>Pawn Pylon</h2>
          <p className="note">{pylonNote}</p>
        </div>
        <button type="button" className="ghost" aria-pressed={placing} disabled={!placing && hud.pylonsReady === 0} onClick={() => game.setPlacing(placing ? null : 'pylon')}>
          {placing ? 'Cancel' : 'Place'}
        </button>
      </div>
      <h2 className="spaced">
        Salvage route <small>{drawing ? `Click up to 5 stops, ${hud.waypoints} set` : runner}</small>
      </h2>
      <div className="segments wide" role="group" aria-label="Salvage route">
        {(Object.keys(ROUTES) as (keyof typeof ROUTES)[]).map((id) => (
          <button key={id} type="button" aria-pressed={hud.route === id} title={ROUTES[id].note} onClick={() => game.setRoute(id)}>
            {ROUTES[id].label}
          </button>
        ))}
        <button type="button" aria-pressed={hud.route === 'custom'} onClick={() => game.setPlacing(drawing ? null : 'route')}>
          {drawing ? 'Done' : 'Draw'}
        </button>
      </div>
    </section>
  );
}

function Debtors({ hud, game }: { hud: HudSnapshot; game: Game }) {
  return (
    <section className="debtors">
      <h2>
        Debtors <small>{hud.tethered ? `${money(hud.owed)} owed` : 'Nobody owes you'}</small>
      </h2>
      {hud.selected && <Selected unit={hud.selected} game={game} stock={hud.items} />}
      {hud.troubled > 0 && (
        <button type="button" className="repo-bad" onClick={() => game.repo('bad')}>
          Repo all bad debt ({hud.troubled})
        </button>
      )}
      <ul>
        {hud.debts.map((d) => (
          <Debtor key={d.id} row={d} game={game} />
        ))}
      </ul>
    </section>
  );
}

function Debtor({ row, game }: { row: DebtRow; game: Game }) {
  return (
    <li className={`debtor ${sectClass(row.faction)} ${row.status}`}>
      <button type="button" className="who" disabled={row.unitId < 0} onClick={() => game.select(row.unitId)}>
        <span>{row.captain ? `Captain ${row.holder}` : row.holder}</span>
        <small>
          {ITEMS[row.item].name}
          {row.faulty && ', faulty'}
        </small>
      </button>
      <span className="owes">
        {money(row.outstanding)}
        <small>{STATUS[row.status]}</small>
      </span>
      <button type="button" className="repo" aria-label={`Repo ${ITEMS[row.item].name} from ${row.holder}`} onClick={() => game.repo(row.id)}>
        Repo
      </button>
    </li>
  );
}

function Selected({ unit, game, stock }: { unit: SelectedUnit; game: Game; stock: ItemRow[] }) {
  const [answer, setAnswer] = useState<{ unit: number; text: string } | null>(null);
  const offer = (item: ItemId): void => {
    const result = game.offer(item);
    setAnswer({ unit: unit.id, text: result === 'sold' ? 'Sold' : (REFUSAL[result] ?? result) });
  };
  const { contract } = unit;
  return (
    <div className={`selected ${sectClass(unit.faction)}`}>
      <div className="row">
        <b>{unit.captain ? `Captain ${unit.name}` : unit.name}</b>
        <button type="button" className="link" onClick={() => game.select(-1)}>
          Clear
        </button>
      </div>
      <p className="note">
        {pct(unit.hp * 100)} health, {Math.round(unit.morale)} morale{unit.gear ? `, carrying a ${ITEMS[unit.gear].name}` : ''}
      </p>
      {contract ? (
        <button type="button" className="repo-bad" onClick={() => game.repo(contract.id)}>
          {contract.status === 'active' ? 'Break contract and repo' : `Repo, ${money(contract.outstanding)} owed`}
        </button>
      ) : unit.gear ? (
        <p className="note">Bought outright. No tether to pull.</p>
      ) : (
        <div className="offers">
          {ITEM_IDS.map((id) => (
            <button key={id} type="button" disabled={(stock.find((s) => s.id === id)?.stock ?? 0) === 0} onClick={() => offer(id)}>
              {OFFER_LABEL[id]}
            </button>
          ))}
        </div>
      )}
      {answer?.unit === unit.id && !unit.gear && (
        <p className="note" role="status">
          {answer.text}
        </p>
      )}
    </div>
  );
}

const OFFER_LABEL: Record<ItemId, string> = { blade: 'Offer blade', talisman: 'Offer talisman', shield: 'Offer shield', pill: 'Offer pill' };
