import type { Game } from '../game/Game';
import type { HudSnapshot } from '../game/snapshot';
import type { CameraPreset } from '../game/types';
import { clock } from './format';

const VIEWS: { id: CameraPreset; label: string }[] = [
  { id: 'overview', label: 'Valley' },
  { id: 'stall', label: 'Stall' },
  { id: 'lane', label: 'Lane' },
];

/** Every key has a button here, or on the ledger tab, so the game plays the same by mouse and by touch. */
export function ControlBar({ hud, game, perf, onPerf }: { hud: HudSnapshot; game: Game; perf: boolean; onPerf: () => void }) {
  const paused = hud.phase === 'paused';
  const placing = hud.placing === 'pylon';
  return (
    <footer className="controls">
      <ol className="log" aria-live="polite">
        {hud.log.map((l) => (
          <li key={l.id} className={l.tone}>
            <time>{clock(l.at)}</time> {l.text}
          </li>
        ))}
      </ol>
      <div className="buttons">
        <button type="button" aria-pressed={paused} title="Space" onClick={() => game.togglePause()}>
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button type="button" aria-pressed={hud.speed === 2} aria-label="2× speed" onClick={() => game.setSpeed(hud.speed === 2 ? 1 : 2)}>
          2×
        </button>
        <span className="segments" role="group" aria-label="Camera">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={hud.camera === v.id} title="C cycles views" onClick={() => game.setCamera(v.id)}>
              {v.label}
            </button>
          ))}
        </span>
        <span className="orders" role="group" aria-label="Orders">
          <button type="button" title="R" disabled={hud.troubled === 0} onClick={() => game.repo('bad')}>
            Repo bad debt <small>{hud.troubled ? `${hud.troubled} unpaid` : 'All paying'}</small>
          </button>
          <button type="button" title="F" aria-pressed={hud.faulty} disabled={hud.faultyLocked > 0} onClick={() => game.toggleFaulty()}>
            Faulty batch <small>{hud.faultyLocked > 0 ? `Held ${Math.ceil(hud.faultyLocked)} s` : hud.faulty ? 'On' : 'Off'}</small>
          </button>
          <button type="button" title="P" aria-pressed={placing} disabled={!placing && hud.pylonsReady === 0} onClick={() => game.setPlacing(placing ? null : 'pylon')}>
            Pawn Pylon <small>{hud.pylonsReady ? `${hud.pylonsReady} ready` : `Next in ${Math.ceil(hud.pylonNext)} s`}</small>
          </button>
        </span>
        <button type="button" aria-pressed={perf} title="Backtick" onClick={onPerf}>
          Perf
        </button>
      </div>
    </footer>
  );
}
