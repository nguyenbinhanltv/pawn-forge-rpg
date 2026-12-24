import { SIM_DT } from '../config';

export const MAX_DPR = 2;
export const cappedDpr = (): number => Math.min(window.devicePixelRatio || 1, MAX_DPR);

export interface LoopClient {
  /** One fixed simulation step of SIM_DT. */
  step(): void;
  /** Draw. `alpha` blends the last two steps, `dt` is effect time after pause and hit-stop. */
  frame(alpha: number, dt: number, realDt: number): void;
  resize(width: number, height: number, dpr: number): void;
}

/** Longest catch-up per frame. A slow machine gets slow motion instead of a spiral of death. */
const MAX_STEPS = 6;

/** Owns requestAnimationFrame. React never sees it. */
export class GameLoop {
  paused = false;
  speed = 1;
  /** 0..1 camera shake energy; the camera rig squares it. */
  trauma = 0;
  fps = 0;
  frameMs = 0;

  private raf = 0;
  private last = 0;
  private acc = 0;
  private freeze = 0;
  private dpr = 0;
  private running = false;
  private readonly host: HTMLElement;
  private readonly client: LoopClient;
  private readonly observer: ResizeObserver;
  private readonly onDispose: () => void;

  constructor(host: HTMLElement, client: LoopClient, onDispose: () => void) {
    this.host = host;
    this.client = client;
    this.onDispose = onDispose;
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(host);
    this.measure();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  /** Stops real time. From here on only `drive` moves the game, one picture per call. */
  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** Holds the simulation for a beat so a heavy blow lands. */
  hitStop(seconds: number): void {
    this.freeze = Math.max(this.freeze, seconds);
  }

  shake(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  dispose(): void {
    this.stop();
    this.observer.disconnect();
    this.onDispose();
  }

  private measure(): void {
    this.dpr = cappedDpr();
    this.client.resize(Math.max(1, this.host.clientWidth), Math.max(1, this.host.clientHeight), this.dpr);
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);
    const real = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    // Moving the window to another monitor changes the pixel ratio without a resize.
    if (cappedDpr() !== this.dpr) this.measure();
    this.drive(real);
  };

  /** One picture: `real` seconds pass, the simulation takes the steps that fit, and the result is drawn. */
  drive(real: number): void {
    let dt = this.paused ? 0 : real * this.speed;
    if (this.freeze > 0 && !this.paused) {
      this.freeze -= real;
      dt *= 0.06;
    }
    this.trauma = Math.max(0, this.trauma - real * 1.7);

    this.acc = Math.min(this.acc + dt, SIM_DT * MAX_STEPS * Math.max(1, this.speed));
    while (this.acc >= SIM_DT) {
      this.acc -= SIM_DT;
      this.client.step();
    }
    const t0 = performance.now();
    this.client.frame(this.acc / SIM_DT, dt, real);
    this.frameMs += (performance.now() - t0 - this.frameMs) * 0.1;
    if (real > 0) this.fps += (1 / real - this.fps) * 0.1;
  }
}
