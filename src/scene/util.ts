import * as THREE from "three";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent approach towards `to`. */
export const damp = (from: number, to: number, lambda: number, dt: number) =>
  to + (from - to) * Math.exp(-lambda * dt);
export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);

/** Small seeded generator, so the library is shelved the same way on every visit. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function place(
  x = 0,
  y = 0,
  z = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = sx,
  sz = sx,
): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
}

function normalise(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = source.index ? source.clone() : source.clone();
  for (const name of Object.keys(g.attributes)) {
    if (name !== "position" && name !== "normal" && name !== "uv") g.deleteAttribute(name);
  }
  const count = g.attributes.position.count;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  if (!g.index) {
    const index = new Uint32Array(count);
    for (let i = 0; i < count; i++) index[i] = i;
    g.setIndex(new THREE.BufferAttribute(index, 1));
  }
  g.clearGroups();
  return g;
}

/** Collects static geometry per material and merges it into one draw call each. */
export class GeoBatch {
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  constructor(private readonly root?: THREE.Matrix4) {}

  add(material: THREE.Material, geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4): this {
    const g = normalise(geometry);
    if (matrix) g.applyMatrix4(matrix);
    if (this.root) g.applyMatrix4(this.root);
    const list = this.parts.get(material);
    if (list) list.push(g);
    else this.parts.set(material, [g]);
    geometry.dispose();
    return this;
  }

  build(parent: THREE.Object3D, options: { cast?: boolean; receive?: boolean } = {}): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = [];
    for (const [material, list] of this.parts) {
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = options.cast ?? true;
      mesh.receiveShadow = options.receive ?? true;
      mesh.matrixAutoUpdate = false;
      parent.add(mesh);
      meshes.push(mesh);
    }
    this.parts.clear();
    return meshes;
  }
}

/** Projects UVs in metres from each face's dominant axis, with the grain along the longest side. */
export function grainUV(geo: THREE.BufferGeometry, tile = 1.3, seed = 0): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  geo.computeBoundingBox();
  const size = geo.boundingBox!.getSize(new THREE.Vector3());
  const longest = size.x >= size.y && size.x >= size.z ? 0 : size.y >= size.z ? 1 : 2;
  const uv = new Float32Array(pos.count * 2);
  const p = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    p[0] = pos.getX(i);
    p[1] = pos.getY(i);
    p[2] = pos.getZ(i);
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    const face = nx >= ny && nx >= nz ? 0 : ny >= nz ? 1 : 2;
    let a = longest;
    let b = 3 - longest - face;
    if (face === longest) {
      a = (longest + 1) % 3;
      b = (longest + 2) % 3;
    }
    uv[i * 2] = p[a] / tile + seed * 0.371;
    uv[i * 2 + 1] = p[b] / tile + p[face] * 0.31 + seed * 0.713;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geo;
}

export function planarUV(geo: THREE.BufferGeometry, tile: number): THREE.BufferGeometry {
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / tile;
    uv[i * 2 + 1] = pos.getZ(i) / tile + pos.getY(i) * 0.8;
  }
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geo;
}

export function scaleUV(geo: THREE.BufferGeometry, s: number): THREE.BufferGeometry {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * s, uv.getY(i) * s);
  return geo;
}

let boxSeed = 0;
/** A timber box, centred on the origin, with continuous grain. */
export function timber(w: number, h: number, d: number, tile = 1.3): THREE.BufferGeometry {
  boxSeed = (boxSeed + 0.6180339887) % 1;
  return grainUV(new THREE.BoxGeometry(w, h, d), tile, boxSeed * 7);
}

export function lathe(draw: (path: THREE.Path) => void, segments = 32, divisions = 6): THREE.BufferGeometry {
  const path = new THREE.Path();
  draw(path);
  return new THREE.LatheGeometry(path.getPoints(divisions), segments);
}

export function tube(points: [number, number, number][], radius: number, segments = 24, radial = 8) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
  return new THREE.TubeGeometry(curve, segments, radius, radial, false);
}

/** Extrudes a shape towards +z, centred on its own thickness, with softened arrises. */
export function carve(shape: THREE.Shape, depth: number, bevel = 0.01, curveSegments = 10): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(depth - bevel * 2, 0.001),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 2,
    curveSegments,
  });
  g.translate(0, 0, -(depth - bevel * 2) / 2);
  return toCreasedNormals(g, 0.7);
}

/** Traces a pointed arch opening. `k` is arc radius ÷ width: 1 is equilateral. */
export function archPath<T extends THREE.Path>(path: T, width: number, foot: number, spring: number, cx = 0, k = 1): T {
  const h = width / 2;
  const r = width * k;
  const theta = Math.acos((r - h) / r);
  path.moveTo(cx - h, foot);
  path.lineTo(cx + h, foot);
  path.lineTo(cx + h, spring);
  path.absarc(cx + h - r, spring, r, 0, theta, false);
  path.absarc(cx - h + r, spring, r, Math.PI - theta, Math.PI, false);
  path.lineTo(cx - h, foot);
  return path;
}

/** The moulded band around a pointed arch: concentric arcs, so its width stays even. */
export function archBand(width: number, band: number, foot: number, spring: number): THREE.Shape {
  const h = width / 2;
  const r = width;
  const c = r - h;
  const inner = Math.acos(c / r);
  const outer = Math.acos(c / (r + band));
  const s = new THREE.Shape();
  s.moveTo(-h - band, foot);
  s.lineTo(-h, foot);
  s.lineTo(-h, spring);
  s.absarc(c, spring, r, Math.PI, Math.PI - inner, true);
  s.absarc(-c, spring, r, inner, 0, true);
  s.lineTo(h, foot);
  s.lineTo(h + band, foot);
  s.lineTo(h + band, spring);
  s.absarc(-c, spring, r + band, 0, outer, false);
  s.absarc(c, spring, r + band, Math.PI - outer, Math.PI, false);
  s.closePath();
  return s;
}

export const archRise = (width: number, k = 1) => {
  const r = width * k;
  return Math.sqrt(r * r - (r - width / 2) ** 2);
};
