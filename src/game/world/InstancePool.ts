import { BufferGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4 } from 'three';
import type { Material, Object3D } from 'three';
import type { DisposalRegistry } from '../engine/DisposalRegistry';

/** An InstancedMesh refilled from scratch every frame: begin, push..., end. */
export class InstancePool {
  readonly mesh: InstancedMesh;
  private readonly fx: InstancedBufferAttribute;
  private n = 0;

  constructor(source: BufferGeometry, material: Material, capacity: number, parent: Object3D, registry: DisposalRegistry) {
    // Share vertex buffers with the source; only the per-instance attribute is new.
    const geometry = new BufferGeometry();
    geometry.setIndex(source.index);
    for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
    this.fx = new InstancedBufferAttribute(new Float32Array(capacity * 2), 2);
    this.fx.setUsage(DynamicDrawUsage);
    geometry.setAttribute('aFx', this.fx);
    registry.track(geometry);
    this.mesh = registry.track(new InstancedMesh(geometry, material, capacity));
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.count = 0;
    parent.add(this.mesh);
  }

  begin(): void {
    this.n = 0;
  }

  push(matrix: Matrix4, flash = 0, glow = 0): void {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    matrix.toArray(this.mesh.instanceMatrix.array, this.n * 16);
    this.fx.setXY(this.n, flash, glow);
    this.n++;
  }

  end(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.fx.needsUpdate = true;
  }

  get count(): number {
    return this.n;
  }
}
