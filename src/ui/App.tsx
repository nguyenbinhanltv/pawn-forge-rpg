import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Game } from '../game/Game';
import { ControlBar } from './ControlBar';
import { ContractDrawer } from './ContractDrawer';
import { Intro } from './Intro';
import { PerfOverlay } from './PerfOverlay';
import { SettlementModal } from './SettlementModal';
import { TopBar } from './TopBar';

type Boot = { state: 'loading'; progress: number } | { state: 'ready'; game: Game } | { state: 'failed'; message: string };

export function App() {
  const stage = useRef<HTMLDivElement>(null);
  const [boot, setBoot] = useState<Boot>({ state: 'loading', progress: 0 });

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

  return (
    <div className="app">
      <div className="stage" ref={stage} />
      {boot.state === 'ready' ? <Hud game={boot.game} /> : <Intro progress={boot.state === 'loading' ? boot.progress : 0} error={boot.state === 'failed' ? boot.message : null} onStart={null} />}
    </div>
  );
}

function Hud({ game }: { game: Game }) {
  const hud = useSyncExternalStore(game.hud.subscribe, game.hud.get);
  const [drawer, setDrawer] = useState(true);
  const [perf, setPerf] = useState(false);
  const inPlay = hud.phase === 'running' || hud.phase === 'paused';

  // Tell the camera how much of the stage the UI covers.
  useEffect(() => {
    const apply = (): void => {
      const wide = window.innerWidth > 760;
      const root = getComputedStyle(document.documentElement);
      const width = parseFloat(root.getPropertyValue('--drawer'));
      if (hud.phase === 'intro' || hud.phase === 'ended') game.setInsets({ left: hud.phase === 'intro' && wide ? 420 : 0, right: 0, top: 0, bottom: wide ? 0 : 240 });
      else game.setInsets({ left: 0, right: wide && drawer ? width : 0, top: wide ? 40 : 90, bottom: wide ? 0 : drawer ? window.innerHeight * 0.44 : 40 });
    };
    apply();
    window.addEventListener('resize', apply);
    return () => window.removeEventListener('resize', apply);
  }, [game, drawer, hud.phase]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      const onControl = e.target instanceof HTMLElement && e.target.closest('button, input') !== null;
      if (e.key === '`') setPerf((p) => !p);
      if (game.hud.get().phase !== 'running' && game.hud.get().phase !== 'paused') return;
      switch (e.key.toLowerCase()) {
        case ' ':
          if (onControl) return;
          e.preventDefault();
          game.togglePause();
          break;
        case 'p':
          game.setPlacing(game.hud.get().placing === 'pylon' ? null : 'pylon');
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
        case 'escape':
          if (game.hud.get().placing) game.setPlacing(null);
          else game.select(-1);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [game]);

  return (
    <>
      {hud.phase === 'intro' && <Intro progress={1} error={null} onStart={() => game.begin()} />}
      {inPlay && (
        <>
          <TopBar hud={hud} game={game} />
          <ContractDrawer hud={hud} game={game} open={drawer} onToggle={() => setDrawer((d) => !d)} />
          <ControlBar hud={hud} game={game} perf={perf} onPerf={() => setPerf((p) => !p)} />
        </>
      )}
      {hud.phase === 'ended' && hud.settlement && <SettlementModal settlement={hud.settlement} game={game} />}
      {perf && <PerfOverlay perf={hud.perf} />}
    </>
  );
}
