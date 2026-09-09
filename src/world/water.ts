import * as THREE from "three/webgpu";
import {
  uniform, time, positionLocal, transformNormalToView, positionViewDirection,
  transformedNormalView, vec3, float, sin, cos, dot, clamp, mix
} from "three/tsl";

// Deep-water Gerstner waves — 4 layered swells, longer wavelengths deliberately given the
// physically-correct deep-water dispersion speed (omega = sqrt(g*k): long waves outrun short
// ones, same as real ocean swell), so the sum reads as ocean chop, not a repeating ripple tile.
const G = 9.8;
const WAVES = [
  { dirX: 1.0, dirZ: 0.25, steepness: 0.32, amplitude: 0.34, wavelength: 24 },
  { dirX: -0.55, dirZ: 0.85, steepness: 0.28, amplitude: 0.2, wavelength: 13 },
  { dirX: 0.3, dirZ: -0.95, steepness: 0.22, amplitude: 0.1, wavelength: 6.5 },
  { dirX: -0.8, dirZ: -0.5, steepness: 0.16, amplitude: 0.045, wavelength: 3 }
].map((w) => {
  const len = Math.hypot(w.dirX, w.dirZ);
  const k = (2 * Math.PI) / w.wavelength;
  return { dirX: w.dirX / len, dirZ: w.dirZ / len, k, omega: Math.sqrt(G * k), Q: w.steepness, A: w.amplitude };
});
const PEAK_HEIGHT = WAVES.reduce((sum, w) => sum + w.A, 0); // sum of all crests aligning at once — used to normalize foam threshold

/**
 * One shared water material for every chunk's water mesh (real-time cost stays flat no matter
 * how many chunks are loaded). Per-chunk position is threaded in through a single uniform that
 * each water mesh overwrites in its own onBeforeRender right before its draw call — draws are
 * still recorded one at a time in JS, so this is safe despite the material being shared.
 */
export function buildWaterMaterial() {
  const chunkOrigin = uniform(new THREE.Vector2(0, 0));
  const worldXZ = positionLocal.xz.add(chunkOrigin);

  // Typed `any`: each accumulator is reassigned to a wider Node<"float"> every iteration below,
  // which the specific VarNode type float(0) infers doesn't structurally accept back.
  let dispX: any = float(0);
  let dispY: any = float(0);
  let dispZ: any = float(0);
  let normalX: any = float(0);
  let normalY: any = float(1);
  let normalZ: any = float(0);

  for (const w of WAVES) {
    const phase = worldXZ.x.mul(w.dirX).add(worldXZ.y.mul(w.dirZ)).mul(w.k).sub(time.mul(w.omega));
    const s = sin(phase);
    const c = cos(phase);
    dispX = dispX.add(c.mul(w.Q * w.A * w.dirX));
    dispZ = dispZ.add(c.mul(w.Q * w.A * w.dirZ));
    dispY = dispY.add(s.mul(w.A));
    normalX = normalX.sub(c.mul(w.dirX * w.k * w.A));
    normalZ = normalZ.sub(c.mul(w.dirZ * w.k * w.A));
    normalY = normalY.sub(s.mul(w.Q * w.k * w.A));
  }

  const wave = {
    offset: vec3(dispX, dispY, dispZ),
    normal: vec3(normalX, normalY, normalZ).normalize(),
    height: dispY
  };

  const material = new THREE.MeshPhysicalNodeMaterial({
    transparent: true,
    side: THREE.DoubleSide,
    depthWrite: false
  });
  material.roughness = 0.08;
  material.metalness = 0.0;
  material.ior = 1.33; // real water — drives the built-in PBR specular/Fresnel response

  material.positionNode = positionLocal.add(wave.offset);
  material.normalNode = transformNormalToView(wave.normal);

  // Fresnel via the framework's own resolved view-space normal/view-direction — cheap, and more
  // transparent looking straight down into the water than skimming across the surface, same as
  // real water's angle-dependent reflectance (Schlick's approximation in miniature).
  const fresnel = float(1).sub(clamp(dot(transformedNormalView, positionViewDirection), 0, 1)).pow(4);

  const deepColor = vec3(0.02, 0.12, 0.22);
  const shallowColor = vec3(0.05, 0.35, 0.42);
  const baseColor = mix(deepColor, shallowColor, fresnel);

  // Crest foam: whitens only where several waves stack up near their combined peak — a cheap
  // stand-in for real whitecaps forming on the steepest, highest points of the wave field.
  const foam = clamp(wave.height.div(PEAK_HEIGHT * 0.85).sub(0.55).mul(3), 0, 1);
  material.colorNode = mix(baseColor, vec3(0.9, 0.94, 0.96), foam);
  material.opacityNode = clamp(mix(float(0.55), float(0.92), fresnel).add(foam.mul(0.3)), 0, 1);

  return {
    material,
    /** Call once per water mesh, right after creating it, so its draw uses its own chunk origin. */
    bindChunkOrigin(mesh: THREE.Mesh, originX: number, originZ: number) {
      mesh.onBeforeRender = () => chunkOrigin.value.set(originX, originZ);
    }
  };
}
