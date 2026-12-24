import { BufferGeometry, Mesh, Vector3 } from 'three';
import type { Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { DisposalRegistry } from './DisposalRegistry';

interface ManifestAsset {
  file: string;
  bytes: number;
  triangles: number;
}
interface Manifest {
  generator: string;
  assets: Record<string, ManifestAsset>;
}

/**
 * Loads the Blender exports listed in public/assets/manifest.json. Every node is
 * translation-only, so parts can be used as raw geometry plus a pivot.
 */
export class AssetLibrary {
  private readonly geometries = new Map<string, BufferGeometry>();
  private readonly positions = new Map<string, Vector3>();
  private readonly registry: DisposalRegistry;

  constructor(registry: DisposalRegistry) {
    this.registry = registry;
  }

  async load(base: string, onProgress: (fraction: number) => void): Promise<void> {
    const response = await fetch(`${base}manifest.json`);
    if (!response.ok) throw new Error(`Asset manifest missing (${response.status}). Run pnpm assets:build.`);
    const manifest = (await response.json()) as Manifest;
    const entries = Object.values(manifest.assets);
    const total = entries.reduce((sum, a) => sum + a.bytes, 0);
    const loader = new GLTFLoader();
    let done = 0;
    await Promise.all(
      entries.map(async (asset) => {
        const gltf = await loader.loadAsync(base + asset.file);
        this.index(gltf.scene);
        done += asset.bytes;
        onProgress(done / total);
      }),
    );
  }

  private index(scene: Object3D): void {
    scene.updateMatrixWorld(true);
    // The exporter's own materials are replaced by the shared ink materials.
    this.registry.trackTree(scene);
    scene.traverse((node) => {
      if (!node.name || node === scene) return;
      this.positions.set(node.name, node.position.clone());
      if (node instanceof Mesh) this.geometries.set(node.name, node.geometry as BufferGeometry);
    });
  }

  geometry(name: string): BufferGeometry {
    const g = this.geometries.get(name);
    if (!g) throw new Error(`Asset mesh "${name}" not found. Rebuild with pnpm assets:build.`);
    return g;
  }

  /** Position of a node or socket relative to its parent. */
  offset(name: string): Vector3 {
    const p = this.positions.get(name);
    if (!p) throw new Error(`Asset node "${name}" not found. Rebuild with pnpm assets:build.`);
    return p;
  }
}
