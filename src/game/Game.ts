import { Plane, Raycaster, Vector2, Vector3, WebGLRenderer } from 'three';
import { ARENA, SIM_DT } from './config';
import { AssetLibrary } from './engine/AssetLibrary';
import { CameraRig } from './engine/CameraRig';
import type { Insets } from './engine/CameraRig';
import { DisposalRegistry } from './engine/DisposalRegistry';
import { Gestures } from './engine/Gestures';
import { cappedDpr, GameLoop } from './engine/GameLoop';
import { PostPipeline } from './engine/PostPipeline';
import { canRecall } from './engine/EconomyEngine';
import type { Terms } from './engine/EconomyEngine';
import { Simulation } from './engine/Simulation';
import type { Settlement } from './engine/Simulation';
import { exportLedgerReport } from './ledgerReport';
import type { ExportResult } from './ledgerReport';
import { buildSnapshot, HudStore, installHooks } from './snapshot';
import type { HudSnapshot, LogLine, PerfStats, Phase, Placing, Tried } from './snapshot';
import type { CameraPreset, ItemId, Point, RouteId, Scenario, SimEvent } from './types';
import { WorldScene } from './world/WorldScene';

const HUD_HZ = 12;
const LOG_LINES = 5;
const CAMERAS: CameraPreset[] = ['overview', 'stall', 'lane'];
/** Clicks within this many pixels of a unit select it. */
const PICK_RADIUS = 34;

const NO_PERF: PerfStats = { fps: 0, frameMs: 0, calls: 0, triangles: 0, instances: 0, geometries: 0, textures: 0, programs: 0, tracked: 0, dpr: 1 };

/**
 * Owns the renderer, the loop and the running campaign. React mounts it, sends it commands,
 * and reads `hud`; nothing here depends on a React render.
 */
export class Game {
  readonly hud: HudStore;
  readonly history: Settlement[] = [];

  private sim: Simulation;
  private phase: Phase = 'intro';
  private placing: Placing = null;
  private selected = -1;
  /** Lasts the visit, not the campaign: nobody needs telling twice. */
  private tried: Tried = { terms: false, subsidy: false, repo: false };
  private log: LogLine[] = [];
  private logId = 0;
  private hudClock = 0;
  private perf: PerfStats = NO_PERF;
  private disposed = false;
  /** Something changed that a paused game still has to draw. */
  private dirty = true;
  /** The pause hook also freezes the settlement backdrop, so captures are repeatable. */
  private held = false;
  /** Set while the hooks step the simulation, to notice events. */
  private readonly watchers = new Set<(e: SimEvent) => void>();

  private readonly registry = new DisposalRegistry();
  private readonly renderer: WebGLRenderer;
  private readonly rig = new CameraRig();
  private readonly assets: AssetLibrary;
  private world: WorldScene | null = null;
  private post: PostPipeline | null = null;
  private loop: GameLoop | null = null;
  private removeHooks: (() => void) | null = null;
  private readonly host: HTMLElement;
  private readonly listeners = new AbortController();

  private readonly ray = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly ground = new Plane(new Vector3(0, 1, 0), 0);
  private readonly hit = new Vector3();
  private readonly probe = new Vector3();

  constructor(host: HTMLElement, seed = 20240) {
    this.host = host;
    this.sim = new Simulation(seed, 1);
    this.hud = new HudStore(this.build());
    // The scene is antialiased in the post pipeline's own target.
    this.renderer = this.registry.track(new WebGLRenderer({ antialias: false, powerPreference: 'high-performance' }));
    this.renderer.info.autoReset = false;
    this.renderer.domElement.className = 'stage-canvas';
    host.append(this.renderer.domElement);
    this.assets = new AssetLibrary(this.registry);
  }

  async load(onProgress: (fraction: number) => void): Promise<void> {
    await this.assets.load(`${import.meta.env.BASE_URL}assets/`, onProgress);
    if (this.disposed) return;
    const low = new URLSearchParams(location.search).get('quality') === 'low';
    this.world = new WorldScene(this.assets, this.renderer, this.registry);
    this.sim.eco.anchor = this.world.tetherAnchor;
    this.post = new PostPipeline(this.renderer, this.world.scene, this.rig.camera, this.registry, low);
    this.loop = new GameLoop(
      this.host,
      {
        step: () => this.step(true),
        frame: (alpha, dt, real) => this.frame(alpha, dt, real),
        resize: (w, h, dpr) => {
          this.rig.resize(w, h);
          this.post?.resize(w, h, dpr);
          this.dirty = true;
        },
      },
      () => this.registry.disposeAll(),
    );
    this.listen();
    this.removeHooks = installHooks({
      snapshot: () => this.build(),
      repo: (target) => this.repo(target),
      setFaulty: (on) => this.command(() => this.sim.eco.setFaulty(on)),
      setWarBalance: (target) => this.setWarBalance(target),
      setCamera: (preset, cut) => this.setCamera(preset, cut),
      setTerms: (item, patch) => this.setTerms(item, patch),
      setSubsidy: (v) => this.setSubsidy(v),
      placePylon: (x, z) => this.command(() => this.sim.war.placePylon(x, z)),
      advance: (seconds, effects = true) => void this.advance(seconds, null, effects),
      advanceUntil: (event, limit) => this.advance(limit, event, true),
      pause: (on) => {
        this.held = on;
        this.setPaused(on);
      },
      picture: () => {
        this.loop?.stop();
        this.loop?.drive(SIM_DT);
      },
      restart: (seed) => this.restart(seed),
      settled: () => this.sim.settlement?.ending ?? null,
    });
    this.loop.start();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.abort();
    this.removeHooks?.();
    if (this.loop) this.loop.dispose();
    else this.registry.disposeAll();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }

  // ------------------------------------------------------------------ commands from the UI

  begin(): void {
    this.command(() => {
      if (this.phase !== 'intro') return;
      this.phase = 'running';
      this.rig.setPreset('overview');
    });
  }

  restart(seed = this.sim.seed + 1): void {
    this.command(() => {
      this.sim = new Simulation(seed, this.history.length + 1);
      if (this.world) this.sim.eco.anchor = this.world.tetherAnchor;
      this.world?.reset();
      this.log = [];
      this.selected = -1;
      this.placing = null;
      this.phase = 'running';
      if (this.loop) this.loop.paused = false;
      this.rig.setPreset('overview');
    });
  }

  setPaused(on: boolean): void {
    this.command(() => {
      if (this.phase !== 'running' && this.phase !== 'paused') return;
      this.phase = on ? 'paused' : 'running';
      if (this.loop) this.loop.paused = on;
    });
  }

  togglePause(): void {
    this.setPaused(this.phase === 'running');
  }

  setSpeed(speed: number): void {
    this.command(() => {
      if (this.loop) this.loop.speed = speed;
    });
  }

  setCamera(preset: CameraPreset, cut = false): void {
    this.command(() => this.rig.setPreset(preset, cut, this.sim.war.front));
  }

  cycleCamera(): void {
    this.setCamera(CAMERAS[(CAMERAS.indexOf(this.rig.preset) + 1) % CAMERAS.length]);
  }

  setInsets(insets: Partial<Insets>): void {
    this.rig.setInsets(insets);
    this.dirty = true;
  }

  setTerms(item: ItemId, patch: Partial<Terms>): void {
    this.learn('terms');
    this.command(() => this.sim.eco.setTerms(item, patch));
  }

  setSubsidy(value: number): void {
    this.learn('subsidy');
    this.command(() => {
      this.sim.eco.subsidy = Math.max(-1, Math.min(1, value));
    });
  }

  toggleFaulty(): void {
    this.command(() => this.sim.eco.setFaulty(!this.sim.eco.faultyBatch));
  }

  forge(item: ItemId): void {
    this.command(() => this.sim.eco.forge(item));
  }

  setAutoForge(on: boolean): void {
    this.command(() => {
      this.sim.eco.autoForge = on;
    });
  }

  /** Puts a hint away, because the player did it or closed it. */
  learn(what: keyof Tried): void {
    if (this.tried[what]) return;
    this.tried = { ...this.tried, [what]: true };
    this.publish();
  }

  repo(target: number | 'all' | 'bad' | 'captain'): number {
    const pulled = this.command(() => {
      const { eco, war } = this.sim;
      if (this.sim.ended) return 0;
      if (target === 'all' || target === 'bad') return eco.recallAll(target, war);
      if (target === 'captain') {
        const c = eco.contracts.find((k) => canRecall(k) && war.unit(k.unitId)?.captain);
        return c && eco.recall(c.id, war) ? 1 : 0;
      }
      return eco.recall(target, war) ? 1 : 0;
    });
    if (pulled > 0) this.learn('repo');
    return pulled;
  }

  offer(item: ItemId): string {
    return this.command(() => this.sim.offer(item, this.selected));
  }

  select(unitId: number): void {
    this.command(() => {
      this.selected = unitId;
    });
  }

  setPlacing(mode: Placing): void {
    this.command(() => {
      this.placing = mode;
      if (mode === 'route') this.sim.salvage.setCustom([]);
      this.world?.setPointer(null, null);
      this.host.classList.toggle('is-placing', mode !== null);
    });
  }

  setRoute(route: Exclude<RouteId, 'custom'>): void {
    this.command(() => {
      this.sim.salvage.setRoute(route);
      if (this.placing === 'route') this.placing = null;
    });
  }

  exportLedger(): Promise<ExportResult> {
    return exportLedgerReport(this.history);
  }

  // ------------------------------------------------------------------ hooks

  private setWarBalance(target: Scenario | number): void {
    this.command(() => {
      if (this.phase === 'intro') this.phase = 'running';
      if (typeof target === 'number') this.sim.war.forceBalance(target);
      else this.sim.applyScenario(target);
    });
  }

  private advance(seconds: number, until: string | null, effects: boolean): boolean {
    if (this.phase === 'intro') this.begin();
    const steps = Math.round(seconds / SIM_DT);
    let seen = false;
    const watch = (e: SimEvent): void => {
      if (e.t === until) seen = true;
    };
    if (until) this.watchers.add(watch);
    for (let i = 0; i < steps && !this.sim.ended && !seen; i++) {
      // Effects only matter for the last moments before someone looks.
      const show = effects && (until !== null || steps - i < 2 / SIM_DT);
      this.step(show);
      if (show) this.world?.update(this.sim, 1, SIM_DT, this.selected);
    }
    this.watchers.delete(watch);
    this.publish();
    return seen;
  }

  // ------------------------------------------------------------------ loop

  private step(effects: boolean): void {
    if (this.phase === 'intro' || this.phase === 'ended') return;
    this.sim.step();
    this.drain(effects);
    if (this.sim.settlement && !this.history.includes(this.sim.settlement)) {
      this.history.push(this.sim.settlement);
      this.phase = 'ended';
      this.placing = null;
      if (this.loop) this.loop.paused = false;
      this.rig.setPreset('stall');
      this.publish();
    }
  }

  private drain(effects: boolean): void {
    const { events } = this.sim;
    if (!events.length) return;
    for (const e of events) {
      if (e.t === 'log') this.log = [...this.log.slice(1 - LOG_LINES), { id: this.logId++, at: this.sim.time, tone: e.tone, text: e.text }];
      if (effects && this.loop) this.world?.handle(e, this.sim, this.loop);
      for (const w of this.watchers) w(e);
    }
    events.length = 0;
  }

  private frame(alpha: number, dt: number, real: number): void {
    const { world, post, loop, renderer } = this;
    if (!world || !post || !loop) return;
    this.rig.update(real, loop.trauma, this.sim.war.front);
    // A paused, settled scene would redraw the same picture, so leave the last one up.
    if ((this.phase !== 'paused' && !this.held) || this.dirty || !this.rig.settled || loop.trauma > 0) {
      const moving = this.phase === 'running' || this.phase === 'paused';
      world.update(this.sim, moving ? alpha : 1, dt, this.selected);
      renderer.info.reset();
      post.render(dt);
      this.dirty = false;
    }

    this.hudClock += real;
    if (this.hudClock < 1 / HUD_HZ) return;
    this.hudClock = 0;
    const { render, memory, programs } = renderer.info;
    this.perf = {
      fps: loop.fps, frameMs: loop.frameMs, calls: render.calls, triangles: render.triangles, instances: world.stats.instances,
      geometries: memory.geometries, textures: memory.textures, programs: programs?.length ?? 0, tracked: this.registry.size, dpr: cappedDpr(),
    };
    this.publish();
  }

  private command<T>(run: () => T): T {
    const result = run();
    // Commands can log or raise events between steps, for example while paused.
    this.drain(true);
    this.dirty = true;
    this.publish();
    return result;
  }

  private publish(): void {
    this.hud.publish(this.build());
  }

  private build(): HudSnapshot {
    return buildSnapshot(this.sim, {
      phase: this.phase, speed: this.loop?.speed ?? 1, placing: this.placing, camera: this.rig.preset,
      selected: this.selected, tried: this.tried, log: this.log, perf: this.perf,
    });
  }

  // ------------------------------------------------------------------ pointer

  private listen(): void {
    const el = this.renderer.domElement;
    const { signal } = this.listeners;
    const gestures = new Gestures();
    el.addEventListener('pointerdown', (e) => {
      gestures.down(e.pointerId, e.clientX, e.clientY, e.pointerType === 'touch');
      el.setPointerCapture(e.pointerId);
    }, { signal });
    el.addEventListener('pointermove', (e) => {
      if (this.placing) {
        this.world?.setPointer(this.groundAt(e), this.placing);
        this.dirty = true;
      }
      const g = gestures.move(e.pointerId, e.clientX, e.clientY);
      if (g?.t === 'orbit') this.rig.orbit(g.dx, g.dy);
      else if (g?.t === 'zoom') this.rig.zoomBy(g.factor);
    }, { signal });
    el.addEventListener('pointerup', (e) => {
      if (gestures.up(e.pointerId)) this.click(e);
    }, { signal });
    el.addEventListener('pointercancel', (e) => gestures.cancel(e.pointerId), { signal });
    el.addEventListener('pointerleave', () => this.world?.setPointer(null, null), { signal });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.rig.dolly(e.deltaY);
    }, { signal, passive: false });
  }

  private click(e: PointerEvent): void {
    const at = this.groundAt(e);
    if (this.placing === 'pylon') {
      if (at && this.command(() => this.sim.war.placePylon(at.x, at.z))) this.setPlacing(null);
      return;
    }
    if (this.placing === 'route') {
      if (!at) return;
      this.command(() => {
        this.sim.salvage.setCustom([...this.sim.salvage.custom, at]);
        if (this.sim.salvage.custom.length >= 5) this.placing = null;
      });
      if (!this.placing) this.world?.setPointer(null, null);
      return;
    }
    this.select(this.unitAt(e));
  }

  private groundAt(e: PointerEvent): Point | null {
    const box = this.renderer.domElement.getBoundingClientRect();
    this.ndc.set(((e.clientX - box.left) / box.width) * 2 - 1, 1 - ((e.clientY - box.top) / box.height) * 2);
    this.ray.setFromCamera(this.ndc, this.rig.camera);
    if (!this.ray.ray.intersectPlane(this.ground, this.hit)) return null;
    const { x, z } = this.hit;
    if (Math.abs(x) > ARENA.halfX + 4 || z < ARENA.minZ - 4 || z > ARENA.maxZ + 3) return null;
    return { x, z };
  }

  /** Nearest unit in screen space. Forgiving, because the targets are small and moving. */
  private unitAt(e: PointerEvent): number {
    const box = this.renderer.domElement.getBoundingClientRect();
    let best = -1;
    let bestD = PICK_RADIUS;
    for (const u of this.sim.war.units) {
      if (!u.active || u.state === 'dead') continue;
      this.probe.set(u.x, u.captain ? 1.6 : 1, u.z).project(this.rig.camera);
      const px = ((this.probe.x + 1) / 2) * box.width + box.left;
      const py = ((1 - this.probe.y) / 2) * box.height + box.top;
      const d = Math.hypot(px - e.clientX, py - e.clientY) - (u.captain ? 10 : 0);
      if (d < bestD) {
        bestD = d;
        best = u.id;
      }
    }
    return best;
  }
}
