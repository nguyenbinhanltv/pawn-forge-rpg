import { useState } from 'react';
import { ITEMS } from '../game/config';
import type { Game } from '../game/Game';
import type { HudSnapshot, ItemRow, SelectedUnit } from '../game/snapshot';
import { ITEM_IDS } from '../game/types';
import type { ItemId } from '../game/types';
import { money, pct, sectClass } from './format';
import { hintText, nextHint } from './guide';

const REFUSAL: Record<string, string> = {
  refused: 'Not at that price',
  'no-stock': 'Out of stock',
  'cannot-pay': 'Their sect cannot pay',
  busy: 'Already armed',
};
const OFFER_LABEL: Record<ItemId, string> = { blade: 'Offer blade', talisman: 'Offer talisman', shield: 'Offer shield', pill: 'Offer pill' };

/** One card over the field: what you are placing, else who you picked, else the next hint. */
export function Notice({ hud, game, ledgerOpen }: { hud: HudSnapshot; game: Game; ledgerOpen: boolean }) {
  const hint = nextHint(hud);
  return (
    <div className="notice">
      {hud.placing ? (
        <Card
          text={hud.placing === 'pylon' ? 'Pick a spot on the field for the pylon.' : `Pick up to five stops for the runner. ${hud.waypoints} set.`}
          button={hud.placing === 'pylon' ? 'Cancel' : 'Done'}
          onClick={() => game.setPlacing(null)}
        />
      ) : hud.selected ? (
        <Selected unit={hud.selected} game={game} stock={hud.items} />
      ) : (
        hint && <Card text={hintText(hint, hud.balance, ledgerOpen)} button="Got it" onClick={() => game.learn(hint)} />
      )}
    </div>
  );
}

function Card({ text, button, onClick }: { text: string; button: string; onClick: () => void }) {
  return (
    <div className="card" role="status">
      <p>{text}</p>
      <button type="button" onClick={onClick}>
        {button}
      </button>
    </div>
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
    <section className={`selected ${sectClass(unit.faction)}`} aria-label="Selected fighter">
      <div className="row">
        <div>
          <b>{unit.captain ? `Captain ${unit.name}` : unit.name}</b>
          <p className="note">
            {pct(unit.hp * 100)} health, {Math.round(unit.morale)} morale{unit.gear ? `, carrying a ${ITEMS[unit.gear].name}` : ''}
          </p>
        </div>
        <button type="button" onClick={() => game.select(-1)}>
          Clear
        </button>
      </div>
      {contract ? (
        <button type="button" className="repo-one" onClick={() => game.repo(contract.id)}>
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
    </section>
  );
}
