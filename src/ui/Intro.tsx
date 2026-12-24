import { CAMPAIGN_SECONDS, MARKET } from '../game/config';

interface Props {
  progress: number;
  error: string | null;
  onStart: (() => void) | null;
}

export function Intro({ progress, error, onStart }: Props) {
  return (
    <main className="intro">
      <h1>Pawn Forge</h1>
      <p className="intro-lede">Two sects are at war and both of them shop here. You never fight. You sell, lease, sabotage and repossess.</p>
      <ol className="intro-rules">
        <li>
          <b>Arm both sides.</b> Leased and pledged goods stay tethered to the stall, and you can pull them back mid-fight.
        </li>
        <li>
          <b>Keep the war level.</b> Subsidise whoever is losing. Slip a faulty batch to whoever is winning.
        </li>
        <li>
          <b>Chase bad debt.</b> Too much unpaid paper and your customers mutiny.
        </li>
      </ol>
      <p>
        To win, reach the closing bell in {CAMPAIGN_SECONDS / 60} minutes with a margin of {MARKET.winMargin * 100}% or more and bad debt of {MARKET.winBadDebt}% or less.
      </p>
      {error ? (
        <p className="intro-error" role="alert">
          The stall could not open: {error}
        </p>
      ) : (
        <button className="primary" type="button" disabled={!onStart} onClick={onStart ?? undefined}>
          {onStart ? 'Open the stall' : `Unpacking ${Math.round(progress * 100)}%`}
        </button>
      )}
      <p className="intro-foot">
        Drag to look around, pinch or scroll to zoom, tap a fighter to meet them.{' '}
        <a href={`${import.meta.env.BASE_URL}licenses.txt`} target="_blank" rel="noopener">
          Licences
        </a>
      </p>
    </main>
  );
}
