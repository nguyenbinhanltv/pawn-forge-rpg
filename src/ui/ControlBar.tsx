import type { Game } from '../game/Game';
import type { HudSnapshot } from '../game/snapshot';
import type { CameraPreset } from '../game/types';
import { clock } from './format';

const VIEWS: { id: CameraPreset; label: string }[] = [
  { id: 'overview', label: 'Valley' },
  { id: 'stall', label: 'Stall' },
  { id: 'lane', label: 'Lane' },
];

export function ControlBar({ hud, game, perf, onPerf }: { hud: HudSnapshot; game: Game; perf: boolean; onPerf: () => void }) {
  const paused = hud.phase === 'paused';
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
        <button type="button" aria-pressed={hud.speed === 2} onClick={() => game.setSpeed(hud.speed === 2 ? 1 : 2)}>
          2× speed
        </button>
        <span className="segments" role="group" aria-label="Camera">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" aria-pressed={hud.camera === v.id} title="C cycles views" onClick={() => game.setCamera(v.id)}>
              {v.label}
            </button>
          ))}
        </span>
        <button type="button" aria-pressed={perf} title="Backtick" onClick={onPerf}>
          Perf
        </button>
      </div>
    </footer>
  );
}
