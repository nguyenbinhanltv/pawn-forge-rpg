export type Gesture = { t: 'orbit'; dx: number; dy: number } | { t: 'zoom'; factor: number } | null;

interface Finger {
  x: number;
  y: number;
}

/** A mouse wobbles less than a thumb. */
const SLOP = { mouse: 6, touch: 12 };

/**
 * Turns raw pointers into camera moves: one pointer orbits, two zoom, and one that comes up where
 * it went down is a tap. It works out its own deltas, because movementX is missing on some phones.
 */
export class Gestures {
  private readonly fingers = new Map<number, Finger>();
  private start: Finger = { x: 0, y: 0 };
  /** Still a possible tap. */
  private still = false;
  private slop = SLOP.mouse;

  down(id: number, x: number, y: number, touch = false): void {
    this.fingers.set(id, { x, y });
    this.start = { x, y };
    this.slop = touch ? SLOP.touch : SLOP.mouse;
    this.still = this.fingers.size === 1;
  }

  move(id: number, x: number, y: number): Gesture {
    const f = this.fingers.get(id);
    if (!f) return null;
    if (this.fingers.size === 1) {
      if (this.still && Math.hypot(x - this.start.x, y - this.start.y) < this.slop) return null;
      this.still = false;
      const dx = x - f.x;
      const dy = y - f.y;
      this.fingers.set(id, { x, y });
      return { t: 'orbit', dx, dy };
    }
    const before = this.spread();
    this.fingers.set(id, { x, y });
    const after = this.spread();
    // Fingers moving apart bring the camera closer.
    return before > 0 && after > 0 ? { t: 'zoom', factor: before / after } : null;
  }

  /** True when this was a tap. */
  up(id: number): boolean {
    const tap = this.fingers.has(id) && this.fingers.size === 1 && this.still;
    this.fingers.delete(id);
    this.still = false;
    return tap;
  }

  /** The browser took the pointer away, so whatever it was doing is not a tap. */
  cancel(id: number): void {
    this.fingers.delete(id);
    this.still = false;
  }

  /** Distance between the first two fingers. A third one is ignored. */
  private spread(): number {
    const [a, b] = this.fingers.values();
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
}
