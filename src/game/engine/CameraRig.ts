import { MathUtils, PerspectiveCamera, Vector3 } from 'three';
import type { CameraPreset } from '../types';

interface Shot {
  target: Vector3;
  yaw: number;
  pitch: number;
  distance: number;
}

const DEG = Math.PI / 180;
const SHOTS: Record<CameraPreset, Shot> = {
  overview: { target: new Vector3(0, 0.6, 1.6), yaw: 0, pitch: 34 * DEG, distance: 33 },
  stall: { target: new Vector3(0.4, 3.9, 11.2), yaw: -24 * DEG, pitch: 9 * DEG, distance: 14.5 },
  lane: { target: new Vector3(0, 1.8, -1.2), yaw: 38 * DEG, pitch: 17 * DEG, distance: 16 },
};

export interface Insets {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Preset shots with drag-to-orbit and wheel zoom on top, plus trauma shake. */
export class CameraRig {
  readonly camera = new PerspectiveCamera(42, 1, 0.5, 260);
  preset: CameraPreset = 'stall';
  private yaw = 0;
  private pitch = 0;
  private zoom = 1;
  private readonly now: Shot;
  private readonly insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };
  private width = 1;
  private height = 1;
  private clock = 0;
  /** False while the camera is still gliding towards its shot. */
  settled = false;

  constructor() {
    const s = SHOTS.stall;
    this.now = { target: s.target.clone(), yaw: s.yaw, pitch: s.pitch, distance: s.distance };
  }

  setPreset(preset: CameraPreset, cut = false, front = 0): void {
    this.preset = preset;
    this.yaw = 0;
    this.pitch = 0;
    this.zoom = 1;
    if (cut) this.follow(1, front);
  }

  orbit(dx: number, dy: number): void {
    this.yaw = MathUtils.clamp(this.yaw - dx * 0.004, -1.1, 1.1);
    this.pitch = MathUtils.clamp(this.pitch + dy * 0.003, -0.35, 0.6);
  }

  dolly(delta: number): void {
    this.zoomBy(Math.exp(delta * 0.0011));
  }

  /** Below 1 moves in, above 1 moves out. */
  zoomBy(factor: number): void {
    this.zoom = MathUtils.clamp(this.zoom * factor, 0.5, 1.45);
  }

  /** Space covered by UI, so the action stays centred in what is left. */
  setInsets(insets: Partial<Insets>): void {
    Object.assign(this.insets, insets);
    this.applyInsets();
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.camera.aspect = width / height;
    this.applyInsets();
  }

  private applyInsets(): void {
    const { left, right, top, bottom } = this.insets;
    this.camera.setViewOffset(this.width, this.height, (right - left) / 2, (bottom - top) / 2, this.width, this.height);
  }

  update(dt: number, trauma: number, front: number): void {
    this.clock += dt;
    this.follow(1 - Math.exp(-dt * 4.2), front);
    const { target, yaw, pitch, distance } = this.now;
    // Narrow windows need to stand further back to see both camps.
    const usable = Math.max(0.3, (this.width - this.insets.left - this.insets.right) / this.height);
    const d = distance * Math.max(1, Math.min(1.9, Math.pow(1.5 / usable, 0.75)));
    const cam = this.camera;
    cam.position.set(
      target.x + Math.sin(yaw) * Math.cos(pitch) * d,
      Math.max(0.8, target.y + Math.sin(pitch) * d),
      target.z + Math.cos(yaw) * Math.cos(pitch) * d,
    );
    cam.lookAt(target);
    const s = trauma * trauma;
    if (s > 0.0001) {
      const t = this.clock * 31;
      cam.position.x += Math.sin(t * 1.1) * s * 0.5;
      cam.position.y += Math.sin(t * 1.7 + 2) * s * 0.4;
      cam.rotateZ(Math.sin(t * 1.3 + 5) * s * 0.025);
    }
    cam.updateMatrixWorld();
  }

  private follow(k: number, front: number): void {
    const s = SHOTS[this.preset];
    const n = this.now;
    const tx = this.preset === 'lane' ? MathUtils.clamp(front, -10, 10) : s.target.x;
    n.target.x += (tx - n.target.x) * k;
    n.target.y += (s.target.y - n.target.y) * k;
    n.target.z += (s.target.z - n.target.z) * k;
    n.yaw += (s.yaw + this.yaw - n.yaw) * k;
    n.pitch += (MathUtils.clamp(s.pitch + this.pitch, 0.08, 1.35) - n.pitch) * k;
    const reach = s.distance * this.zoom - n.distance;
    n.distance += reach * k;
    const drift = Math.abs(tx - n.target.x) + Math.abs(s.target.z - n.target.z) + Math.abs(s.yaw + this.yaw - n.yaw) * 10 + Math.abs(MathUtils.clamp(s.pitch + this.pitch, 0.08, 1.35) - n.pitch) * 10;
    this.settled = drift + Math.abs(reach * (1 - k)) < 0.01;
  }
}
