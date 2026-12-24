import type { HudSnapshot, Tried } from '../game/snapshot';

export type HintId = keyof Tried;

/** Past this the war is visibly tipping, but still inside the trading band. */
const TIPPING = 20;

/** The one thing worth telling a new player right now. Each goes away for good once they have done it. */
export function nextHint(hud: Pick<HudSnapshot, 'tried' | 'troubled' | 'balance'>): HintId | null {
  if (!hud.tried.repo && hud.troubled > 0) return 'repo';
  if (!hud.tried.subsidy && Math.abs(hud.balance) > TIPPING) return 'subsidy';
  return hud.tried.terms ? null : 'terms';
}

export function hintText(id: HintId, balance: number, ledgerOpen: boolean): string {
  const open = ledgerOpen ? 'In' : 'Open';
  switch (id) {
    case 'repo':
      return 'Someone owes you and is not paying. Press Repo bad debt to pull the weapon back.';
    case 'subsidy': {
      const losing = balance > 0 ? 'Demon' : 'Righteous';
      return `The ${losing} Sect is losing. ${open} the ledger${ledgerOpen ? ',' : ' and'} move Subsidy towards ${losing} to level the war.`;
    }
    case 'terms':
      return `Both sects buy from you on their own. ${open} the ledger${ledgerOpen ? ',' : ' to'} set what each item costs and how it is paid.`;
  }
}

/** Escape backs out of one thing at a time. With nothing left, it hands the player back to the page around the game. */
export function escapeDoes(hud: Pick<HudSnapshot, 'phase' | 'placing' | 'selected'>, framed: boolean): 'cancel' | 'deselect' | 'leave' | null {
  if (hud.phase === 'running' || hud.phase === 'paused') {
    if (hud.placing) return 'cancel';
    if (hud.selected) return 'deselect';
  }
  return framed ? 'leave' : null;
}
