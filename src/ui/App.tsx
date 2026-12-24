import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent } from 'react';
import type { Game } from '../game/Game';
import { ControlBar } from './ControlBar';
import { ContractDrawer } from './ContractDrawer';
import { Intro } from './Intro';
import { PerfOverlay } from './PerfOverlay';
import { SettlementModal } from './SettlementModal';
import { Notice } from './Notice';
import { TopBar } from './TopBar';
import { escapeDoes } from './guide';
import { COMPACT, UPRIGHT, useMedia } from './useMedia';

/** The page that shows the game in a frame. */
const SITE = 'https://alandev.io.vn';

type Boot = { state: 'loading'; progress: number } | { state: 'ready'; game: Game } | { state: 'failed'; message: string };

export function App() {
  const stage = useRef<HTMLDivElement>(null);
  const [boot, setBoot] = useState<Boot>({ state: 'loading', progress: 0 });
  const upright = useMedia(UPRIGHT);

  useEffect(() => {
    let live = true;
    let game: Game | null = null;
    void (async () => {
      try {
        const { Game } = await import('../game/Game');
        if (!live || !stage.current) return;
        game = new Game(stage.current);
        await game.load((progress) => live && setBoot({ state: 'loading', progress }));
        if (live) setBoot({ state: 'ready', game });
      } catch (error) {
        console.error(error);
        if (live) setBoot({ state: 'failed', message: error instanceof Error ? error.message : String(error) });
      }
    })();
    return () => {
      live = false;
      game?.dispose();
    };
  }, []);

  useEffect(() => {
    // Inside a frame, keys go to the page around the game until something in here takes focus.
    const focus = (): void => window.focus();
    window.addEventListener('pointerdown', focus, true);
    return () => window.removeEventListener('pointerdown', focus, true);
  }, []);

  // A button that was clicked would keep focus, and then Space would press it again instead of pausing.
  const release = (e: MouseEvent): void => {
    const el = document.activeElement;
    if (e.detail > 0 && el instanceof HTMLButtonElement) el.blur();
  };

  return (
    <div className="app" onClick={release}>
      <div className="stage" ref={stage} />
      {upright && (
        <div className="turn">
          <h1>Pawn Forge</h1>
          <p>Turn your phone sideways to play.</p>
        </div>
      )}
      {boot.state === 'ready' ? <Hud game={boot.game} upright={upright} /> : <Intro progress={boot.state === 'loading' ? boot.progress : 0} error={boot.state === 'failed' ? boot.message : null} onStart={null} />}
    </div>
  );
}

function Hud({ game, upright }: { game: Game; upright: boolean }) {
  const hud = useSyncExternalStore(game.hud.subscribe, game.hud.get);
  // On a small stage the ledger would hide half the war, so it starts closed.
  const [drawer, setDrawer] = useState(() => !window.matchMedia(COMPACT).matches);
  const [perf, setPerf] = useState(false);
  const inPlay = hud.phase === 'running' || hud.phase === 'paused';

  // Nobody can see the stall behind the "turn your phone" screen, so it waits.
  useEffect(() => {
    if (!upright || game.hud.get().phase !== 'running') return;
    game.setPaused(true);
    return () => game.setPaused(false);
  }, [game, upright]);

  // Tell the camera how much of the stage the UI covers.
  useEffect(() => {
    const width = (selector: string): number => document.querySelector(selector)?.clientWidth ?? 0;
    const apply = (): void => {
      if (hud.phase === 'intro') game.setInsets({ left: width('.intro') * 0.95, right: 0, top: 0, bottom: 0 });
      else if (hud.phase === 'ended') game.setInsets({ left: 0, right: 0, top: 0, bottom: 0 });
      else game.setInsets({ left: 0, right: width('.drawer'), top: window.matchMedia(COMPACT).matches ? 30 : 40, bottom: 0 });
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [game, drawer, hud.phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const now = game.hud.get();
      const playing = now.phase === 'running' || now.phase === 'paused';
      if (e.key === ' ' && playing) {
        // Space presses a focused button. Held down anywhere else it would scroll the page around the game.
        if (e.target instanceof HTMLElement && e.target.closest('button, a, input[type="checkbox"]')) return;
        e.preventDefault();
        if (!e.repeat) game.togglePause();
        return;
      }
      if (e.repeat) return;
      if (e.key === 'Escape') {
        const does = escapeDoes(now, window.parent !== window);
        if (does === 'cancel') game.setPlacing(null);
        else if (does === 'deselect') game.select(-1);
        else if (does === 'leave') window.parent.postMessage('leave-game', SITE);
        return;
      }
      if (e.key === '`') setPerf((p) => !p);
      if (!playing) return;
      switch (e.key.toLowerCase()) {
        case 'p':
          game.setPlacing(now.placing === 'pylon' ? null : 'pylon');
          break;
        case 'r':
          game.repo('bad');
          break;
        case 'f':
          game.toggleFaulty();
          break;
        case 'c':
          game.cycleCamera();
          break;
        case 'd':
          setDrawer((d) => !d);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [game]);

  return (
    <div className={`hud ${drawer ? 'ledger-open' : ''}`}>
      {hud.phase === 'intro' && <Intro progress={1} error={null} onStart={() => game.begin()} />}
      {inPlay && (
        <>
          <TopBar hud={hud} game={game} />
          <ContractDrawer hud={hud} game={game} open={drawer} onToggle={() => setDrawer((d) => !d)} />
          <Notice hud={hud} game={game} ledgerOpen={drawer} />
          <ControlBar hud={hud} game={game} perf={perf} onPerf={() => setPerf((p) => !p)} />
        </>
      )}
      {hud.phase === 'ended' && hud.settlement && <SettlementModal settlement={hud.settlement} game={game} />}
      {perf && <PerfOverlay perf={hud.perf} />}
    </div>
  );
}
