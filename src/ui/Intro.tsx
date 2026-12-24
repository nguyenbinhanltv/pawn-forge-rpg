interface Props {
  progress: number;
  error: string | null;
  onStart: (() => void) | null;
}

export function Intro({ progress, error, onStart }: Props) {
  return (
    <main className="intro">
      <p className="intro-kicker">Pawn Forge RPG</p>
      <h1>Chủ Tiệm Đóng Thế</h1>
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
      {error ? (
        <p className="intro-error" role="alert">
          The stall could not open: {error}
        </p>
      ) : (
        <button className="primary" type="button" disabled={!onStart} onClick={onStart ?? undefined}>
          {onStart ? 'Open the stall' : `Unpacking ${Math.round(progress * 100)}%`}
        </button>
      )}
    </main>
  );
}
