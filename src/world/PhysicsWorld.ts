import RAPIER from "@dimforge/rapier3d-compat";

const GRAVITY_Y = -28;

// Real rigid-body physics: terrain becomes a static trimesh collider per chunk (rebuilt
// whenever the chunk's visual mesh changes, so it always matches exactly, caves included),
// and cars/props become dynamic bodies. Rapier's solver resolves overlaps between them
// automatically — this is what "two objects shouldn't sit inside each other" actually needs;
// the old per-entity voxel-AABB code could only ever check against terrain, never against
// other spawned objects.
export class PhysicsWorld {
  private world!: RAPIER.World;
  private chunkBodies = new Map<string, RAPIER.RigidBody>();
  private ready = false;

  async init() {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });

    // A real bottom to the world for everything Rapier drives (cars, mobs, props) — the player's
    // own voxel-AABB collision has its own bedrock floor (see ChunkManager.isSolid), but these
    // are separate rigid bodies that only ever collide against per-chunk terrain trimeshes, so a
    // hole blown/dug through to y=0 would otherwise drop them into an endless fall with nothing
    // there to catch them. Wide flat cuboid, not an infinite plane — Rapier3D has no halfspace
    // shape — but comfortably covers anywhere the world actually streams terrain.
    const floorBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -3, 0));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(5000, 2, 5000), floorBody);

    this.ready = true;
  }

  get isReady() {
    return this.ready;
  }

  step(dt: number) {
    if (!this.ready) return;
    this.world.timestep = dt;
    this.world.step();
  }

  setChunkCollider(key: string, positions: Float32Array, originX: number, originZ: number) {
    if (!this.ready) return;
    this.removeChunk(key);
    if (positions.length === 0) return;

    const indices = new Uint32Array(positions.length / 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i;

    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(originX, 0, originZ);
    const body = this.world.createRigidBody(bodyDesc);
    const colliderDesc = RAPIER.ColliderDesc.trimesh(positions, indices);
    this.world.createCollider(colliderDesc, body);
    this.chunkBodies.set(key, body);
  }

  removeChunk(key: string) {
    const body = this.chunkBodies.get(key);
    if (body) {
      this.world.removeRigidBody(body);
      this.chunkBodies.delete(key);
    }
  }

  createDynamicBox(x: number, y: number, z: number, halfExtents: [number, number, number]): RAPIER.RigidBody {
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z).setLinearDamping(0.2);
    const body = this.world.createRigidBody(bodyDesc);
    const colliderDesc = RAPIER.ColliderDesc.cuboid(...halfExtents)
      .setDensity(1)
      .setFriction(0.9)
      .setRestitution(0.02);
    this.world.createCollider(colliderDesc, body);
    return body;
  }

  removeBody(body: RAPIER.RigidBody) {
    if (!this.ready) return;
    this.world.removeRigidBody(body);
  }
}
