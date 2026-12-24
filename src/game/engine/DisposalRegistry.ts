import { Material, Mesh, Texture } from 'three';
import type { Object3D } from 'three';

export interface Disposable {
  dispose(): void;
}

/**
 * Owns every GPU resource the game creates. Three.js never frees geometries, materials,
 * textures or render targets on its own, so anything not tracked here is a leak.
 */
export class DisposalRegistry {
  private readonly items = new Set<Disposable>();
  private closed = false;

  track<T extends Disposable>(item: T): T {
    // Late arrivals (an asset finishing its download after teardown) are freed on the spot.
    if (this.closed) item.dispose();
    else this.items.add(item);
    return item;
  }

  /** Tracks every geometry, material and texture found under an object. */
  trackTree<T extends Object3D>(root: T): T {
    root.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      this.track(node.geometry as Disposable);
      const materials: unknown[] = Array.isArray(node.material) ? node.material : [node.material];
      for (const m of materials) {
        if (!(m instanceof Material)) continue;
        this.track(m);
        for (const value of Object.values(m)) if (value instanceof Texture) this.track(value);
      }
    });
    return root;
  }

  release(item: Disposable): void {
    if (this.items.delete(item)) item.dispose();
  }

  get size(): number {
    return this.items.size;
  }

  disposeAll(): void {
    this.closed = true;
    // Reverse order: things built from other things go first.
    for (const item of [...this.items].reverse()) item.dispose();
    this.items.clear();
  }
}
