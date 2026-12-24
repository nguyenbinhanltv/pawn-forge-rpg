import { Matrix4 } from 'three';
import type { Object3D } from 'three';
import type { AssetLibrary } from '../engine/AssetLibrary';
import type { DisposalRegistry } from '../engine/DisposalRegistry';
import type { InkMaterials } from '../engine/inkMaterials';
import { ITEM_IDS } from '../types';
import type { ItemId } from '../types';
import { InstancePool } from './InstancePool';

export const ITEM_MESH: Record<ItemId, string> = {
  blade: 'rental_blade',
  talisman: 'parry_talisman',
  shield: 'collateral_greatshield',
  pill: 'tainted_qi_pill',
};

/** Every copy of the four goods, wherever it is: in a hand, on the rack, or in flight. */
export class ItemPools {
  private readonly pools: Record<ItemId, InstancePool>;
  private readonly grips: Record<ItemId, Matrix4>;
  private readonly m = new Matrix4();

  constructor(assets: AssetLibrary, materials: InkMaterials, parent: Object3D, registry: DisposalRegistry) {
    const pools = {} as Record<ItemId, InstancePool>;
    const grips = {} as Record<ItemId, Matrix4>;
    for (const id of ITEM_IDS) {
      pools[id] = new InstancePool(assets.geometry(ITEM_MESH[id]), materials.instanced, 96, parent, registry);
      const g = assets.offset(`${ITEM_MESH[id]}__grip`);
      grips[id] = new Matrix4().makeTranslation(-g.x, -g.y, -g.z);
    }
    this.pools = pools;
    this.grips = grips;
  }

  begin(): void {
    for (const id of ITEM_IDS) this.pools[id].begin();
  }

  /** `hand` is where the grip pivot should land. */
  push(item: ItemId, hand: Matrix4, flash = 0, glow = 0): void {
    this.pools[item].push(this.m.multiplyMatrices(hand, this.grips[item]), flash, glow);
  }

  end(): void {
    for (const id of ITEM_IDS) this.pools[id].end();
  }

  get count(): number {
    return ITEM_IDS.reduce((n, id) => n + this.pools[id].count, 0);
  }
}
