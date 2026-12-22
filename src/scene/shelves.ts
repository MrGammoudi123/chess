import * as THREE from "three";
import { ROOM } from "./config";
import type { Materials } from "./materials";
import { GeoBatch, carve, place, seeded, timber } from "./util";

interface CaseSpec {
  x: number;
  z: number;
  turn: number;
  bays: number;
  bay: number;
  height: number;
  depth: number;
  wall: number;
}

interface Volume {
  matrix: THREE.Matrix4;
  color: THREE.Color;
  height: number;
  seed: number;
  gilt: number;
  thickness: number;
}

const BINDINGS: [string, number][] = [
  ["#5e1d19", 16],
  ["#76321f", 12],
  ["#8b5a30", 11],
  ["#24392c", 14],
  ["#1d2f45", 15],
  ["#33211a", 13],
  ["#4a1f30", 7],
  ["#8a6a31", 6],
  ["#b7a480", 5],
  ["#3d4350", 5],
];

/** A closed volume in unit space: spine rounded towards +z, foot at y = 0. */
function volumeGeometry(): THREE.BufferGeometry {
  const outline: [number, number, number, number][] = [
    // x, z, normal x, normal z
    [-0.5, 0, -1, 0],
    [-0.5, 0.92, -1, 0],
    [-0.5, 0.92, -0.62, 0.78],
    [-0.26, 0.985, -0.3, 0.95],
    [0, 1, 0, 1],
    [0.26, 0.985, 0.3, 0.95],
    [0.5, 0.92, 0.62, 0.78],
    [0.5, 0.92, 1, 0],
    [0.5, 0, 1, 0],
  ];
  const position: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  outline.forEach(([x, z, nx, nz], i) => {
    position.push(x, 0, z, x, 1, z);
    normal.push(nx, 0, nz, nx, 0, nz);
    if (i > 0 && i !== 2 && i !== 7) {
      const k = i * 2;
      index.push(k - 2, k, k - 1, k, k + 1, k - 1);
    }
  });
  const base = position.length / 3;
  const top: [number, number][] = [
    [-0.5, 0],
    [-0.5, 0.92],
    [-0.26, 0.985],
    [0, 1],
    [0.26, 0.985],
    [0.5, 0.92],
    [0.5, 0],
  ];
  top.forEach(([x, z]) => {
    position.push(x, 1, z);
    normal.push(0, 1, 0);
  });
  for (let i = 1; i < top.length - 1; i++) index.push(base, base + i, base + i + 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  g.setIndex(index);
  return g;
}

/** One material for every binding; bands, fillets, labels and gilding come from a per-book seed. */
function bindingMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.66 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute vec4 aVolume;
        varying vec4 vVolume;
        varying vec3 vBookPos;
        varying vec3 vBookNrm;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vVolume = aVolume;
        vBookPos = position;
        vBookNrm = normal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        varying vec4 vVolume;
        varying vec3 vBookPos;
        varying vec3 vBookNrm;
        float bookHash(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }`,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        float gilding = 0.0;
        {
          float H = vVolume.x, seed = vVolume.y;
          float v = vBookPos.y;
          float ym = v * H;
          float xm = vBookPos.x * vVolume.w;
          float s1 = fract(seed * 7.13), s2 = fract(seed * 13.7), s3 = fract(seed * 29.3), s4 = fract(seed * 51.9);
          float spine = smoothstep(0.25, 0.6, vBookNrm.z);
          float top = step(0.5, vBookNrm.y);
          float px = max(fwidth(ym), fwidth(xm)) + 1e-5;
          vec3 leather = diffuseColor.rgb;

          leather *= 0.84 + 0.3 * bookHash(floor(vec2(ym * 210.0, xm * 210.0)) + seed * 91.0) * smoothstep(0.012, 0.003, px);
          leather *= mix(1.0, 0.72, smoothstep(0.3, 0.5, abs(vBookPos.x)) * spine);

          // Raised bands divide the spine into panels.
          float n = 4.0 + floor(s1 * 3.0);
          float q = v * n;
          float fromBand = abs(fract(q + 0.5) - 0.5) / n * H;
          float inner = step(0.05, v) * step(v, 0.96);
          float banded = step(0.3, s2) * inner * spine;
          float soft = px * 0.7;
          float band = (1.0 - smoothstep(0.0032 - soft, 0.0032 + soft, fromBand)) * banded;
          float under = smoothstep(0.0075, 0.0035, fromBand) * (1.0 - band) * banded;
          leather *= 1.0 + 0.45 * band - 0.38 * under;

          // Gilt fillets beside each band, rules at head and tail.
          float line = 0.0009 + soft;
          float fillet = (1.0 - smoothstep(line * 0.4, line, abs(fromBand - 0.0066))) * banded;
          float rules = 1.0 - smoothstep(line * 0.4, line, min(abs(ym - 0.011), abs(H - ym - 0.011)));
          rules = max(rules, 1.0 - smoothstep(line * 0.4, line, min(abs(ym - 0.016), abs(H - ym - 0.016))));
          rules *= spine;

          // A lettering-piece in a second colour, with a few lines of tooled title.
          float slot = n - 2.0 - floor(s3 * 1.99);
          float r = q - slot;
          float side = smoothstep(0.46, 0.43, abs(vBookPos.x));
          float label = step(0.16, r) * step(r, 0.84) * side * spine;
          vec3 piece = s4 < 0.4 ? vec3(0.16, 0.022, 0.018) : s4 < 0.7 ? vec3(0.018, 0.042, 0.028) : vec3(0.022, 0.016, 0.014);
          leather = mix(leather, piece, label * step(0.25, s3));
          float row = r * 6.0;
          float width = 0.18 + 0.2 * bookHash(vec2(floor(row), seed * 77.0));
          float letters = step(0.36, bookHash(vec2(floor(xm / 0.0021), floor(row) + seed * 133.0)));
          letters = mix(0.62, letters, smoothstep(0.0028, 0.0009, px));
          float text = step(1.5, row) * step(row, 4.5) * step(0.3, fract(row)) * step(abs(vBookPos.x), width) * letters * spine;

          gilding = clamp(max(max(fillet, rules), text * 0.9), 0.0, 1.0) * vVolume.z * (1.0 - top);
          leather = mix(leather, vec3(0.86, 0.6, 0.26), gilding);

          // Head of the text block, between the boards.
          float leaves = 0.8 + 0.2 * step(0.5, fract(vBookPos.x * 22.0));
          float block = step(abs(vBookPos.x), 0.42) * step(vBookPos.z, 0.9);
          leather = mix(leather, mix(leather * 0.8, vec3(0.36, 0.3, 0.2) * leaves, block), top);

          // The shelf above, and the neighbours, hold back the light.
          float shade = mix(1.0, 0.4, smoothstep(0.62, 1.08, v) * (1.0 - top));
          shade *= mix(1.0, 0.3, (1.0 - spine) * (1.0 - top) * smoothstep(1.0, 0.5, vBookPos.z));
          shade *= mix(0.62, 1.0, smoothstep(0.0, 0.12, v));
          diffuseColor.rgb = leather * shade;
        }`,
      )
      .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.34, gilding);")
      .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, 0.95, gilding);");
  };
  material.customProgramCacheKey = () => "bindings";
  return material;
}

function buildCase(spec: CaseSpec, m: Materials, wood: GeoBatch, volumes: Volume[], rand: () => number) {
  const { bays, bay, height, depth } = spec;
  const post = 0.05;
  const W = bays * bay + post;
  const root = place(spec.x, 0, spec.z, 0, spec.turn, 0);
  const add = (material: THREE.Material, g: THREE.BufferGeometry, local: THREE.Matrix4) =>
    wood.add(material, g, new THREE.Matrix4().multiplyMatrices(root, local));

  const tall = height > 2;
  const head = tall ? 0.34 : 0.05;
  const plinth = 0.15;

  add(m.walnutDark, timber(W, height, 0.025), place(0, height / 2, 0.0125));
  add(m.walnut, timber(W + 0.05, plinth, depth + 0.04), place(0, plinth / 2, depth / 2 + 0.02));
  add(m.walnut, timber(W + 0.02, 0.03, depth + 0.025), place(0, plinth + 0.012, depth / 2 + 0.012));

  for (let i = 0; i <= bays; i++) {
    const x = -W / 2 + post / 2 + i * bay;
    add(m.walnut, timber(post, height, depth), place(x, height / 2, depth / 2));
    if (tall) {
      const h = height - head - plinth;
      add(m.walnut, new THREE.CylinderGeometry(0.021, 0.021, h, 10, 1, true), place(x, plinth + h / 2, depth));
      add(m.walnut, new THREE.CylinderGeometry(0.036, 0.024, 0.08, 10), place(x, height - head - 0.02, depth));
      add(m.walnut, new THREE.CylinderGeometry(0.026, 0.036, 0.08, 10), place(x, plinth + 0.06, depth));
    }
  }

  // Shelves, taller at the foot for folios.
  const rows: { y: number; clear: number }[] = [];
  const top = height - head;
  for (let y = plinth + 0.025, i = 0; y < top - 0.24; i++) {
    const clear = Math.min(tall ? Math.max(0.3, 0.45 - i * 0.015) : 0.42, top - y);
    rows.push({ y, clear });
    y += clear + 0.03;
    if (y < top - 0.05) add(m.walnut, timber(W - post, 0.03, depth - 0.035), place(0, y - 0.015, (depth - 0.035) / 2));
  }

  if (tall) {
    for (let i = 0; i < bays; i++) {
      const b = bay - post;
      const s = new THREE.Shape();
      s.moveTo(-b / 2, 0);
      s.lineTo(-b / 2, 0.36);
      s.lineTo(b / 2, 0.36);
      s.lineTo(b / 2, 0);
      s.quadraticCurveTo(b * 0.38, 0.2, 0, 0.3);
      s.quadraticCurveTo(-b * 0.38, 0.2, -b / 2, 0);
      add(m.walnut, carve(s, 0.03, 0.007), place(-W / 2 + post + b / 2 + i * bay, height - 0.52, depth - 0.02));
    }
    add(m.walnut, timber(W + 0.05, 0.06, depth + 0.05), place(0, height - 0.19, depth / 2 + 0.025));
    add(m.walnut, timber(W + 0.1, 0.05, depth + 0.1), place(0, height - 0.135, depth / 2 + 0.05));
    add(m.walnut, timber(W + 0.17, 0.045, depth + 0.16), place(0, height - 0.088, depth / 2 + 0.08));
    // A crenellated cresting: this is a castle, after all.
    const teeth = Math.round((W + 0.17) / 0.2);
    for (let i = 0; i < teeth; i++) {
      const x = -(W + 0.17) / 2 + ((i + 0.5) / teeth) * (W + 0.17);
      add(m.walnut, new THREE.BoxGeometry(0.11, 0.085, 0.035), place(x, height - 0.025, depth + 0.13));
    }
  } else {
    add(m.walnut, timber(W + 0.05, 0.045, depth + 0.05), place(0, height - 0.02, depth / 2 + 0.02));
  }

  // Books.
  const total = BINDINGS.reduce((n, [, w]) => n + w, 0);
  const binding = () => {
    let r = rand() * total;
    for (const [hex, weight] of BINDINGS) {
      r -= weight;
      if (r <= 0) return new THREE.Color(hex);
    }
    return new THREE.Color(BINDINGS[0][0]);
  };
  const push = (local: THREE.Matrix4, color: THREE.Color, h: number, t: number, seed: number, gilt: number) => {
    const c = color.clone();
    c.offsetHSL((rand() - 0.5) * 0.012, (rand() - 0.5) * 0.1, (rand() - 0.5) * 0.035);
    volumes.push({
      matrix: new THREE.Matrix4().multiplyMatrices(root, local),
      color: c,
      height: h,
      thickness: t,
      seed,
      gilt,
    });
  };

  for (let i = 0; i < bays; i++) {
    const x0 = -W / 2 + post + i * bay + 0.006;
    const x1 = x0 + bay - post - 0.012;
    for (const { y, clear } of rows) {
      let x = x0;
      while (x < x1 - 0.02) {
        const r = rand();
        const room = x1 - x;
        if (r < 0.05 && room > 0.34) {
          // A few volumes laid flat.
          const n = 2 + Math.floor(rand() * 4);
          const length = 0.22 + rand() * 0.05;
          let yy = y;
          for (let k = 0; k < n && yy < y + clear - 0.08; k++) {
            const t = 0.028 + rand() * 0.034;
            const h = length - rand() * 0.04;
            const d = 0.16 + rand() * 0.05;
            push(
              place(x + length, yy + t / 2, depth - 0.05 - d, 0, (rand() - 0.5) * 0.12, Math.PI / 2, t, h, d),
              binding(),
              h,
              t,
              rand(),
              rand() < 0.6 ? 0.25 + rand() * 0.45 : 0,
            );
            yy += t;
          }
          x += length + 0.02;
          continue;
        }
        if (r < 0.085 && room < bay * 0.8) {
          x += 0.05 + rand() * 0.12;
          continue;
        }
        // A run: either a uniform set or a single stray volume.
        const run = rand() < 0.42 ? 3 + Math.floor(rand() * 7) : 1 + Math.floor(rand() * 2);
        const color = binding();
        const seed = rand();
        const gilt = rand() < 0.7 ? 0.2 + rand() * rand() * 0.75 : 0;
        const h0 = clear * (0.62 + rand() * 0.3);
        const d0 = 0.17 + rand() * 0.07;
        const t0 = 0.024 + rand() * rand() * 0.05;
        const inset = 0.03 + rand() * 0.022;
        for (let k = 0; k < run && x < x1 - t0; k++) {
          const t = t0 * (0.88 + rand() * 0.24);
          const h = h0 * (run > 2 ? 1 : 0.94 + rand() * 0.1);
          if (x + t > x1) break;
          const last = k === run - 1 && rand() < 0.16 && x + t + h * 0.2 < x1;
          const lean = last ? 0.1 + rand() * 0.09 : (rand() - 0.5) * 0.012;
          const foot = last ? h * Math.sin(lean) : 0;
          push(
            place(x + t / 2 + foot, y + (last ? 0.002 + (t / 2) * Math.sin(lean) : 0), depth - inset - rand() * 0.008 - d0, 0, 0, last ? lean : lean, t, h, d0),
            color,
            h,
            t,
            run > 2 ? seed : rand(),
            gilt,
          );
          x += t + foot + 0.0012;
        }
      }
    }
  }
}

/** Lines every wall with bookcases and returns the group. */
export function buildShelves(m: Materials): THREE.Group {
  const group = new THREE.Group();
  const rand = seeded(4711);
  const cases: CaseSpec[] = [];
  const HALF = Math.PI / 2;

  for (const side of [-1, 1]) {
    cases.push({ x: side * 3.29, z: ROOM.back, turn: 0, bays: 3, bay: 1.0, height: 5.15, depth: 0.36, wall: 0 });
    cases.push({ x: side * 3.05, z: ROOM.front, turn: Math.PI, bays: 3, bay: 1.12, height: 4.9, depth: 0.36, wall: 2 });
  }
  for (const z of [-3.0, -0.4, 2.2]) {
    cases.push({ x: ROOM.halfW, z, turn: -HALF, bays: 2, bay: 1.05, height: 4.5, depth: 0.36, wall: 1 });
    cases.push({ x: -ROOM.halfW, z, turn: HALF, bays: 2, bay: 1.05, height: 1.17, depth: 0.34, wall: 3 });
  }
  cases.push({ x: ROOM.halfW, z: 4.44, turn: -HALF, bays: 1, bay: 1.3, height: 4.5, depth: 0.36, wall: 1 });

  const wood = new GeoBatch();
  const walls: Volume[][] = [[], [], [], []];
  for (const spec of cases) buildCase(spec, m, wood, walls[spec.wall], rand);
  wood.build(group, { cast: false });

  const material = bindingMaterial();
  const unit = volumeGeometry();
  for (const volumes of walls) {
    const geometry = unit.clone();
    const data = new Float32Array(volumes.length * 4);
    const mesh = new THREE.InstancedMesh(geometry, material, volumes.length);
    volumes.forEach((v, i) => {
      mesh.setMatrixAt(i, v.matrix);
      mesh.setColorAt(i, v.color);
      data.set([v.height, v.seed, v.gilt, v.thickness], i * 4);
    });
    geometry.setAttribute("aVolume", new THREE.InstancedBufferAttribute(data, 4));
    mesh.receiveShadow = true;
    mesh.instanceMatrix.needsUpdate = true;
    group.add(mesh);
  }
  unit.dispose();
  return group;
}
