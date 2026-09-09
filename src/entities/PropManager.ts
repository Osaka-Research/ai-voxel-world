import * as THREE from "three";
import { Prop, type PropPart } from "./Prop";
import type { PhysicsWorld } from "../world/PhysicsWorld";

export class PropManager {
  private scene: THREE.Scene;
  private physics: PhysicsWorld;
  props: Prop[] = [];

  constructor(scene: THREE.Scene, physics: PhysicsWorld) {
    this.scene = scene;
    this.physics = physics;
  }

  spawn(x: number, y: number, z: number, parts: PropPart[]): Prop {
    const prop = new Prop(this.physics, this.scene, x, y, z, parts);
    this.props.push(prop);
    return prop;
  }

  /** Must be called whenever a prop is destroyed externally (e.g. picked up as a holdable item) — otherwise update() keeps calling syncMesh() on a Rapier body that no longer exists, which hangs the WASM module instead of throwing a catchable error. */
  remove(prop: Prop) {
    const i = this.props.indexOf(prop);
    if (i >= 0) this.props.splice(i, 1);
  }

  update(elapsed: number) {
    for (const prop of this.props) prop.syncMesh(elapsed);
  }
}
