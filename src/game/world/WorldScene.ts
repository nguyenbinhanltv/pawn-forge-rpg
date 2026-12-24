import { AdditiveBlending, Color, CylinderGeometry, DirectionalLight, Fog, Group, HemisphereLight, IcosahedronGeometry, Matrix4, Mesh, MeshBasicMaterial, PCFShadowMap, PointLight, RingGeometry, Scene, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import type { WebGLRenderer } from 'three';
import { ARENA, PYLON } from '../config';
import type { AssetLibrary } from '../engine/AssetLibrary';
import type { DisposalRegistry } from '../engine/DisposalRegistry';
import { createInkMaterials, createSkyMaterial } from '../engine/inkMaterials';
import type { InkMaterials } from '../engine/inkMaterials';
import type { Simulation } from '../engine/Simulation';
import { ITEM_IDS } from '../types';
import type { ItemId, Point, SimEvent } from '../types';
import { Bursts } from './Bursts';
import { InstancePool } from './InstancePool';
import { ItemPools } from './ItemPools';
import { RepoBeamVFX } from './RepoBeamVFX';
import { SalvageView } from './SalvageView';
import { UnitView } from './UnitView';

const PUFFS = 11;
const ITEM_TINT: Record<ItemId, string> = { blade: '#ffc64d', talisman: '#ff8a5a', shield: '#8fb4ff', pill: '#b6ff70' };

interface Delivery {
  unitId: number;
  item: ItemId;
  t: number;
}

interface PylonView {
  root: Group;
  crystal: Mesh;
  dome: Mesh;
}

/** What the camera feels when something happens in the world. */
export interface Feedback {
  shake(amount: number): void;
  hitStop(seconds: number): void;
}

/** The Three.js side of a campaign. Reads the simulation, never writes to it. */
export class WorldScene {
  readonly scene = new Scene();
  readonly tetherAnchor: Vector3;
  private readonly materials: InkMaterials;
  private readonly units: UnitView;
  private readonly items: ItemPools;
  private readonly salvage: SalvageView;
  private readonly beams: RepoBeamVFX;
  private readonly bursts: Bursts;
  private readonly smoke: InstancePool;
  private readonly pylons: PylonView[] = [];
  private readonly arm: Mesh;
  private readonly merchant: Mesh;
  private readonly core: Mesh;
  private readonly fire: PointLight;
  private readonly ghost: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly chosen: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly domeMaterial: ShaderMaterial;
  private readonly rack: Vector3[];
  private readonly counter: Vector3;
  private readonly chimney: Vector3;
  private readonly anvil: Vector3;
  private readonly deliveries: Delivery[] = [];
  private readonly m = new Matrix4();
  private readonly r = new Matrix4();
  private readonly v = new Vector3();
  private readonly w = new Vector3();
  private clock = 0;
  private hammer = 0;

  constructor(assets: AssetLibrary, renderer: WebGLRenderer, registry: DisposalRegistry) {
    const { scene } = this;
    this.materials = createInkMaterials(registry);
    const { solid } = this.materials;
    const haze = new Color('#a9b3a6');
    scene.fog = new Fog(haze, 48, 150);
    scene.background = haze;

    const sky = new Mesh(registry.track(new SphereGeometry(1, 24, 12)), createSkyMaterial(registry));
    (sky.material as ShaderMaterial).side = 1;
    sky.renderOrder = -10;
    sky.frustumCulled = false;
    scene.add(sky);

    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    const sun = new DirectionalLight('#ffe6c4', 2.9);
    sun.position.set(-27, 31, 13);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -38, right: 38, top: 26, bottom: -26, near: 4, far: 95 });
    sun.shadow.bias = -0.0012;
    sun.shadow.normalBias = 0.14;
    scene.add(sun, sun.target, new HemisphereLight('#b9d2e6', '#7a6248', 1.35));
    registry.track(sun);

    const fixed = (name: string, parent: Group | Scene, cast = true): Mesh => {
      const mesh = new Mesh(assets.geometry(name), solid);
      mesh.position.copy(assets.offset(name));
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      mesh.name = name;
      parent.add(mesh);
      return mesh;
    };
    fixed('terrain', scene, false);
    fixed('mountains', scene, false);
    for (const n of ['trading_lane', 'props_rocks', 'props_pines', 'camp_righteous', 'camp_demon', 'banner_righteous', 'banner_demon']) fixed(n, scene);

    const stall = new Group();
    stall.position.set(ARENA.stall.x, 0, ARENA.stall.z);
    scene.add(stall);
    for (const n of ['stall_body', 'stall_anvil', 'furnace_shell', 'stall_wheel_0', 'stall_wheel_1', 'stall_wheel_2', 'stall_wheel_3']) fixed(n, stall);
    this.core = fixed('furnace_core', stall, false);
    this.merchant = fixed('merchant_body', stall);
    this.arm = new Mesh(assets.geometry('merchant_arm'), solid);
    this.arm.position.copy(assets.offset('merchant_arm'));
    this.arm.castShadow = true;
    this.merchant.add(this.arm);

    const inStall = (name: string, parent?: string): Vector3 => {
      const p = assets.offset(name).clone().add(stall.position);
      return parent ? p.add(assets.offset(parent)) : p;
    };
    this.tetherAnchor = inStall('socket_tether');
    this.counter = inStall('socket_counter');
    this.anvil = inStall('socket_anvil', 'stall_anvil');
    this.chimney = inStall('socket_chimney', 'furnace_core');
    this.rack = [0, 1, 2, 3].map((i) => inStall(`socket_rack_${i}`));
    this.fire = new PointLight('#ff8a3a', 20, 11, 1.7);
    this.fire.position.copy(inStall('socket_furnace', 'furnace_core')).add(new Vector3(0, 0.5, 0.5));
    scene.add(this.fire);

    this.domeMaterial = registry.track(
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: { uTime: { value: 0 } },
        vertexShader: /* glsl */ `
          varying vec3 vN, vV, vP;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vN = normalize(normalMatrix * normal);
            vV = normalize(-mv.xyz);
            vP = position;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          varying vec3 vN, vV, vP;
          void main() {
            float rim = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.4);
            float bands = smoothstep(0.93, 1.0, sin(vP.y * 5.0 - uTime * 2.2)) * 0.4;
            float base = 1.0 - smoothstep(0.0, 0.5, vP.y);
            gl_FragColor = vec4(vec3(1.0, 0.76, 0.32) * (rim * 0.75 + bands * 0.35 + base * 0.6), 1.0);
          }`,
      }),
    );
    const domeGeometry = registry.track(new SphereGeometry(PYLON.radius, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2));
    for (let i = 0; i < PYLON.slots; i++) {
      const root = new Group();
      fixed('pawn_pylon', root);
      const crystal = fixed('pawn_pylon__crystal', root, false);
      const dome = new Mesh(domeGeometry, this.domeMaterial);
      dome.renderOrder = 5;
      root.add(dome);
      root.visible = false;
      scene.add(root);
      this.pylons.push({ root, crystal, dome });
    }

    const ring = (inner: number, outer: number, colour: string): Mesh<RingGeometry, MeshBasicMaterial> => {
      const mesh = new Mesh(
        registry.track(new RingGeometry(inner, outer, 40).rotateX(-Math.PI / 2)),
        registry.track(new MeshBasicMaterial({ color: new Color(colour).multiplyScalar(1.6), transparent: true, opacity: 0.85, depthWrite: false })),
      );
      mesh.visible = false;
      mesh.renderOrder = 2;
      scene.add(mesh);
      return mesh;
    };
    this.ghost = ring(PYLON.radius - 0.22, PYLON.radius, '#ffc64d');
    this.chosen = ring(0.85, 1.05, '#fff0c8');
    const pin = new Mesh(registry.track(new CylinderGeometry(0.07, 0.07, 3, 6).translate(0, 1.5, 0)), this.ghost.material);
    this.ghost.add(pin);

    this.items = new ItemPools(assets, this.materials, scene, registry);
    this.units = new UnitView(assets, this.materials, scene, registry);
    this.salvage = new SalvageView(assets, this.materials, scene, registry);
    this.bursts = new Bursts(scene, registry);
    this.beams = new RepoBeamVFX(scene, this.tetherAnchor, registry);

    const puff = registry.track(new IcosahedronGeometry(0.5, 0));
    const n = puff.attributes.position.count;
    // Match the vertex layout of the Blender assets so the puffs can share the ink material.
    puff.setAttribute('color', puff.attributes.position.clone());
    for (let i = 0; i < n; i++) puff.attributes.color.setXYZ(i, 0.17, 0.18, 0.2);
    for (let i = 0; i < n; i++) puff.attributes.uv.setXY(i, 0, 0);
    this.smoke = new InstancePool(puff, this.materials.instanced, PUFFS, scene, registry);
    this.smoke.mesh.castShadow = false;
  }

  get stats(): { instances: number; tethers: number; links: number } {
    return {
      instances: this.units.instances + this.items.count + this.salvage.instances + this.bursts.live + this.beams.linkCount + this.beams.tethers,
      tethers: this.beams.tethers,
      links: this.beams.linkCount,
    };
  }

  /** Clears anything still in flight from the last campaign. */
  reset(): void {
    this.deliveries.length = 0;
    this.units.awaiting.clear();
  }

  // ------------------------------------------------------------------ events

  handle(e: SimEvent, sim: Simulation, feel: Feedback): void {
    const b = this.bursts;
    switch (e.t) {
      case 'hit':
        b.spark(e.x, 1.2, e.z, e.heavy ? 5 : 2, '#fff1c9', e.heavy ? 6 : 4, e.heavy ? 0.09 : 0.06);
        break;
      case 'parry':
        b.spark(e.x, 1.4, e.z, 7, '#ffd27a', 6, 0.07, 3);
        break;
      case 'death':
        b.spark(e.x, 1, e.z, e.captain ? 26 : 8, e.faction === 0 ? '#5fe0b0' : '#ff4a3a', e.captain ? 8 : 4.5, 0.1, 1.5);
        if (e.captain) {
          b.ring(e.x, e.z, 4.5, e.faction === 0 ? '#5fe0b0' : '#ff4a3a', 0.8);
          feel.shake(0.35);
          feel.hitStop(0.06);
        }
        break;
      case 'deliver':
        this.deliveries.push({ unitId: e.unitId, item: e.item, t: 0 });
        this.units.awaiting.add(e.unitId);
        break;
      case 'backlash':
        b.ring(e.x, e.z, e.r * 1.6, '#a8ff5e', 0.95, 1.9);
        b.ring(e.x, e.z, e.r * 0.8, '#ffffff', 0.45, 2.2);
        b.spark(e.x, 1.3, e.z, 34, '#b8ff66', 10, 0.14, 2.4);
        b.spark(e.x, 1.1, e.z, 18, '#7a4bb0', 7, 0.19, 1.3);
        feel.shake(0.6);
        feel.hitStop(0.11);
        break;
      case 'snap':
        b.ring(e.x, e.z, e.r * 1.2, '#ff7a26', 0.7);
        b.spark(e.x, 1.3, e.z, 24, '#ff9a3a', 9, 0.11, 2.6);
        feel.shake(0.4);
        break;
      case 'yank':
        b.spark(e.x, 1.2, e.z, 20, '#ffc64d', 8, 0.1, 2.8);
        b.spark(e.x, 1.2, e.z, 8, '#dfe6ea', 6, 0.15, 1);
        b.ring(e.x, e.z, 2.2, '#ffb347', 0.5);
        feel.shake(0.22);
        feel.hitStop(0.05);
        break;
      case 'reeled':
        b.spark(this.tetherAnchor.x, this.tetherAnchor.y, this.tetherAnchor.z, 12, '#ffd98a', 5, 0.08, 2.6);
        break;
      case 'pylon':
        b.ring(e.x, e.z, e.r * 1.3, e.up ? '#ffc64d' : '#c9d2d6', 0.9);
        if (e.up) feel.shake(0.25);
        break;
      case 'raid':
        b.spark(e.x, 1.6, e.z + 0.8, 6, '#ffc64d', 5, 0.09, 2);
        feel.shake(0.12);
        break;
      case 'cartHit':
        b.spark(e.x, 0.9, e.z, 14, '#c09a6b', 6, 0.12, 1);
        break;
      case 'pickup':
        b.spark(e.x, 0.4, e.z, 4, '#ffb347', 3, 0.06);
        break;
      case 'forged':
        b.spark(this.anvil.x, this.anvil.y + 0.2, this.anvil.z, 9, ITEM_TINT[e.item], 4, 0.07, 2.6);
        break;
      case 'overheat':
        b.spark(this.chimney.x, this.chimney.y, this.chimney.z, 40, '#ff6a26', 8, 0.13, 3);
        feel.shake(0.7);
        break;
      case 'audit':
        b.ring(sim.eco.anchor.x - 2.7, ARENA.stall.z, 7, '#ff4a3a', 1.1);
        feel.shake(0.5);
        break;
      default:
        break;
    }
  }

  setPointer(at: Point | null, mode: 'pylon' | 'route' | null): void {
    this.ghost.visible = at !== null && mode !== null;
    if (!at) return;
    this.ghost.position.set(at.x, 0.12, at.z);
    const k = mode === 'route' ? 0.16 : 1;
    this.ghost.scale.set(k, mode === 'route' ? 0.6 : 1, k);
  }

  // ------------------------------------------------------------------ per frame

  /** `dt` is effect time: zero while paused, slowed during hit-stop. */
  update(sim: Simulation, alpha: number, dt: number, selected: number): void {
    this.clock += dt;
    const time = this.clock;
    this.items.begin();
    this.units.update(sim.war.units, sim.eco.contracts, this.items, alpha, time, selected);
    this.drawDeliveries(sim, alpha, dt, time);
    this.drawRack(sim, time);
    this.beams.update(sim.eco.contracts, sim.war.units, sim.eco.recalls, this.items, this.bursts, alpha, time, dt, selected);
    this.items.end();
    this.salvage.update(sim.salvage, ARENA.dock, alpha, time);
    this.bursts.update(dt);
    this.drawPylons(sim, time);
    this.drawForge(sim, dt, time);

    const u = selected >= 0 ? sim.war.unit(selected) : null;
    this.chosen.visible = u !== null;
    if (u) {
      this.chosen.position.set(u.px + (u.x - u.px) * alpha, 0.1, u.pz + (u.z - u.pz) * alpha);
      this.chosen.scale.setScalar((u.captain ? 1.5 : 1) * (1 + 0.06 * Math.sin(time * 6)));
    }
  }

  private drawDeliveries(sim: Simulation, alpha: number, dt: number, time: number): void {
    for (let i = this.deliveries.length - 1; i >= 0; i--) {
      const d = this.deliveries[i];
      d.t += dt / 0.6;
      const u = sim.war.unit(d.unitId);
      if (d.t >= 1 || !u || u.gear !== d.item) {
        this.deliveries.splice(i, 1);
        this.units.awaiting.delete(d.unitId);
        if (u && d.t >= 1) this.bursts.spark(u.x, 1.4, u.z, 6, ITEM_TINT[d.item], 4, 0.07, 2.4);
        continue;
      }
      this.w.set(u.px + (u.x - u.px) * alpha, 1.2, u.pz + (u.z - u.pz) * alpha);
      this.v.lerpVectors(this.counter, this.w, d.t);
      this.v.y += Math.sin(d.t * Math.PI) * 5;
      this.m.makeRotationY(time * 9).multiply(this.r.makeRotationX(time * 13)).setPosition(this.v);
      this.items.push(d.item, this.m, 0.2, 1);
      if (dt > 0) this.bursts.spark(this.v.x, this.v.y, this.v.z, 1, ITEM_TINT[d.item], 1, 0.07, 2);
    }
  }

  /** Stock you can sell is stock you can see. */
  private drawRack(sim: Simulation, time: number): void {
    ITEM_IDS.forEach((id, slot) => {
      const n = Math.min(3, sim.eco.stock[id]);
      const at = this.rack[slot];
      for (let i = 0; i < n; i++) {
        const y = at.y + (id === 'blade' ? -0.35 : 0.1) + (id === 'pill' ? -0.55 : 0);
        this.m.makeRotationY(Math.PI / 2 + (id === 'talisman' ? Math.sin(time + i) * 0.1 : 0)).setPosition(at.x + 0.12 + i * 0.2, y, at.z);
        this.items.push(id, this.m.scale(RACK_SCALE), 0, sim.eco.faultyBatch ? 0.8 + 0.8 * Math.sin(time * 6 + i) : 0);
      }
    });
  }

  private drawPylons(sim: Simulation, time: number): void {
    this.domeMaterial.uniforms.uTime.value = time;
    for (const view of this.pylons) view.root.visible = false;
    for (const p of sim.war.pylons) {
      const view = this.pylons[p.slot];
      const age = p.total - p.left;
      const rise = 1 - Math.pow(1 - Math.min(1, age / 0.45), 3);
      const fade = Math.min(1, p.left / 0.6);
      view.root.visible = true;
      view.root.position.set(p.x, (rise - 1) * 3, p.z);
      view.crystal.rotation.y = time * 2;
      view.crystal.position.y = 2.72 + Math.sin(time * 3) * 0.12;
      // The dome shivers in its last seconds: time to get the cart out.
      const shiver = p.left < 3 ? 1 + 0.015 * Math.sin(time * 40) : 1;
      view.dome.scale.setScalar(Math.max(0.01, rise * fade * shiver));
      view.dome.position.y = (1 - rise) * 3;
    }
  }

  private drawForge(sim: Simulation, dt: number, time: number): void {
    const { eco } = sim;
    const heat = eco.heat / 100;
    const flicker = 1 + Math.sin(time * 17) * 0.08 + Math.sin(time * 41) * 0.05;
    this.fire.intensity = (6 + 30 * heat) * flicker;
    this.core.scale.setScalar(1);
    this.core.position.y = 0.78 + (eco.overheated > 0 ? Math.sin(time * 60) * 0.02 : 0);

    const working = eco.queue.length > 0 && eco.overheated <= 0;
    const before = this.hammer;
    if (working) this.hammer += dt * (1.6 + heat * 1.4);
    const beat = this.hammer % 1;
    this.arm.rotation.x = working ? (beat < 0.65 ? -1.5 * Math.sin((beat / 0.65) * Math.PI * 0.5) : -1.5 + ((beat - 0.65) / 0.35) ** 2 * 1.9) : -0.35 + Math.sin(time * 1.5) * 0.05;
    this.merchant.rotation.y = working ? Math.sin(this.hammer * Math.PI * 2) * 0.06 : Math.sin(time * 0.6) * 0.3;
    if (working && Math.floor(this.hammer) > Math.floor(before)) this.bursts.spark(this.anvil.x, this.anvil.y + 0.1, this.anvil.z, 5, '#ffb04a', 4, 0.05, 3);

    this.smoke.begin();
    const down = eco.overheated > 0;
    const thick = down ? 0.85 : 0.35 + heat * 0.55;
    for (let i = 0; i < PUFFS; i++) {
      const t = (time * 0.16 + i / PUFFS) % 1;
      const s = thick * (0.4 + t * 1.5) * Math.min(1, (1 - t) * 3) * Math.min(1, t * 8);
      if (s <= 0.02) continue;
      // Heavy smoke blows sideways, clear of the chains running out to the field.
      const drift = down ? t * 8 : t * t * 2.6;
      this.m.makeRotationY(i * 2.1 + time * 0.3).multiply(this.r.makeScale(s, s, s));
      this.m.setPosition(this.chimney.x + drift + Math.sin(i * 1.9 + time) * 0.25 * t, this.chimney.y + t * (down ? 3.4 : 6.5), this.chimney.z - t * 0.8);
      this.smoke.push(this.m);
    }
    this.smoke.end();
  }
}

const RACK_SCALE = new Vector3(0.72, 0.72, 0.72);
