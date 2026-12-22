import * as THREE from "three";
import { NICHE, ROOM, TABLE_Y } from "./config";
import type { Materials } from "./materials";
import { GeoBatch, archPath, carve, lathe, lerp, place, planarUV, scaleUV, seeded, timber, tube } from "./util";

/** `delay` < 0 burns from the start; otherwise the seconds into the memory at which it catches. */
export interface Wick {
  position: THREE.Vector3;
  size: number;
  delay: number;
}

export interface Furniture {
  group: THREE.Group;
  wicks: Wick[];
  spheres: THREE.Group;
  lastMove: THREE.MeshBasicMaterial;
}

type V3 = [number, number, number];

function candle(b: GeoBatch, m: Materials, wicks: Wick[], at: V3, h: number, r: number, delay: number) {
  const g = lathe(
    (p) => {
      p.moveTo(0, 0);
      p.lineTo(r, 0);
      p.lineTo(r * 1.03, h * 0.45);
      p.lineTo(r, h - 0.006);
      p.quadraticCurveTo(r * 0.98, h, r * 0.78, h);
      p.quadraticCurveTo(r * 0.4, h - 0.007, 0, h - 0.007);
    },
    14,
    4,
  );
  const uv = g.attributes.uv;
  const pos = g.attributes.position;
  for (let i = 0; i < uv.count; i++) uv.setY(i, pos.getY(i) / h);
  b.add(delay < 0 ? m.wax : m.waxCold, g, place(...at));
  b.add(m.iron, new THREE.CylinderGeometry(0.0011, 0.0011, 0.014, 5), place(at[0], at[1] + h - 0.002, at[2]));
  wicks.push({ position: new THREE.Vector3(at[0], at[1] + h + 0.004, at[2]), size: 0.6 + r * 26, delay });
}

function table(b: GeoBatch, m: Materials) {
  const top = lathe(
    (p) => {
      p.moveTo(0, 0.712);
      p.lineTo(0.9, 0.712);
      p.quadraticCurveTo(0.945, 0.715, 0.955, 0.734);
      p.lineTo(0.962, 0.741);
      p.quadraticCurveTo(0.995, 0.746, 0.995, 0.762);
      p.quadraticCurveTo(0.993, TABLE_Y, 0.966, TABLE_Y);
      p.lineTo(0, TABLE_Y);
    },
    96,
    5,
  );
  b.add(m.polished, planarUV(top, 1.5));
  b.add(m.brass, new THREE.RingGeometry(0.9, 0.9065, 128).rotateX(-Math.PI / 2), place(0, TABLE_Y + 0.0006, 0));
  b.add(m.brass, new THREE.RingGeometry(0.884, 0.8862, 128).rotateX(-Math.PI / 2), place(0, TABLE_Y + 0.0006, 0));
  const apron = lathe(
    (p) => {
      p.moveTo(0.76, 0.628);
      p.lineTo(0.812, 0.628);
      p.quadraticCurveTo(0.826, 0.632, 0.822, 0.648);
      p.lineTo(0.815, 0.652);
      p.lineTo(0.815, 0.696);
      p.quadraticCurveTo(0.822, 0.708, 0.86, 0.713);
    },
    72,
    4,
  );
  b.add(m.polished, scaleUV(apron, 1));
  const column = lathe(
    (p) => {
      p.moveTo(0, 0.09);
      p.lineTo(0.1, 0.09);
      p.quadraticCurveTo(0.155, 0.1, 0.155, 0.15);
      p.lineTo(0.15, 0.2);
      p.bezierCurveTo(0.15, 0.225, 0.085, 0.225, 0.08, 0.27);
      p.bezierCurveTo(0.075, 0.33, 0.145, 0.35, 0.15, 0.42);
      p.bezierCurveTo(0.153, 0.49, 0.072, 0.51, 0.066, 0.56);
      p.lineTo(0.068, 0.575);
      p.quadraticCurveTo(0.105, 0.58, 0.105, 0.595);
      p.quadraticCurveTo(0.105, 0.612, 0.08, 0.618);
      p.bezierCurveTo(0.09, 0.665, 0.2, 0.7, 0.34, 0.713);
    },
    40,
    8,
  );
  b.add(m.polished, column);
  const leg = new THREE.Shape();
  leg.moveTo(0.06, 0.3);
  leg.bezierCurveTo(0.27, 0.32, 0.3, 0.12, 0.5, 0.115);
  leg.bezierCurveTo(0.58, 0.11, 0.63, 0.135, 0.685, 0.085);
  leg.bezierCurveTo(0.715, 0.045, 0.69, 0.016, 0.63, 0.016);
  leg.bezierCurveTo(0.55, 0.016, 0.57, 0.055, 0.48, 0.055);
  leg.bezierCurveTo(0.32, 0.055, 0.22, 0.12, 0.06, 0.12);
  leg.closePath();
  for (let i = 0; i < 4; i++) {
    const g = scaleUV(carve(leg, 0.085, 0.02, 14), 1.2);
    b.add(m.polished, g, place(0, 0, 0, 0, Math.PI / 4 + (i * Math.PI) / 2, 0));
  }
}

/** Tall carved armchair with a gabled back, as in the painting. Faces +z. */
function gothicChair(m: Materials, root: THREE.Matrix4, group: THREE.Group) {
  const b = new GeoBatch(root);
  const spire = () =>
    lathe(
      (p) => {
        p.moveTo(0.046, 0);
        p.lineTo(0.046, 0.022);
        p.lineTo(0.03, 0.03);
        p.lineTo(0.034, 0.05);
        p.quadraticCurveTo(0.012, 0.1, 0.007, 0.17);
        p.absarc(0, 0.186, 0.017, -1.1, Math.PI / 2, false);
      },
      8,
      4,
    );
  const turned = (h: number, r: number) =>
    lathe(
      (p) => {
        p.moveTo(0, 0);
        p.lineTo(r * 0.8, 0);
        p.quadraticCurveTo(r * 1.15, h * 0.05, r * 0.8, h * 0.12);
        p.bezierCurveTo(r * 0.5, h * 0.2, r * 1.25, h * 0.4, r, h * 0.56);
        p.bezierCurveTo(r * 0.8, h * 0.7, r * 0.55, h * 0.72, r * 0.6, h * 0.78);
        p.quadraticCurveTo(r * 1.2, h * 0.82, r * 0.7, h * 0.88);
        p.lineTo(r * 0.9, h);
      },
      14,
      5,
    );
  for (const s of [-1, 1]) {
    b.add(m.walnut, timber(0.066, 1.44, 0.066), place(s * 0.335, 0.72, -0.27));
    b.add(m.walnut, spire(), place(s * 0.335, 1.44, -0.27));
    b.add(m.walnut, turned(0.44, 0.042), place(s * 0.32, 0, 0.26));
    b.add(m.walnut, timber(0.056, 0.045, 0.52), place(s * 0.335, 0.765, -0.01, -0.03, 0, 0));
    b.add(m.walnut, new THREE.CylinderGeometry(0.046, 0.046, 0.068, 20), place(s * 0.335, 0.742, 0.262, 0, 0, Math.PI / 2));
    b.add(m.walnut, new THREE.CylinderGeometry(0.02, 0.02, 0.08, 12), place(s * 0.335, 0.742, 0.262, 0, 0, Math.PI / 2));
    b.add(m.walnut, turned(0.27, 0.03), place(s * 0.335, 0.48, 0.19));
    b.add(m.walnut, timber(0.045, 0.075, 0.5), place(s * 0.325, 0.44, 0));
    b.add(m.walnut, timber(0.03, 0.03, 0.5), place(s * 0.325, 0.13, 0));
  }
  b.add(m.walnut, timber(0.66, 0.085, 0.045), place(0, 0.435, 0.265));
  b.add(m.walnut, timber(0.6, 0.07, 0.045), place(0, 0.435, -0.27));
  b.add(m.walnut, timber(0.62, 0.03, 0.03), place(0, 0.13, 0.02));

  const seat = new THREE.Shape();
  seat.moveTo(-0.29, -0.25);
  seat.lineTo(0.29, -0.25);
  seat.quadraticCurveTo(0.3, 0, 0.29, 0.25);
  seat.quadraticCurveTo(0, 0.28, -0.29, 0.25);
  seat.quadraticCurveTo(-0.3, 0, -0.29, -0.25);
  b.add(m.tapestry, scaleUV(carve(seat, 0.1, 0.036, 8), 1.7), place(0, 0.505, 0, -Math.PI / 2, 0, 0));

  const gable = new THREE.Shape();
  gable.moveTo(-0.305, 0.52);
  gable.lineTo(0.305, 0.52);
  gable.lineTo(0.305, 1.3);
  gable.lineTo(0, 1.74);
  gable.lineTo(-0.305, 1.3);
  gable.closePath();
  gable.holes.push(archPath(new THREE.Path(), 0.47, 0.6, 1.06, 0, 0.74));
  for (const [x, y] of [[-0.034, 1.485], [0.034, 1.485], [0, 1.545]]) {
    const hole = new THREE.Path();
    hole.absarc(x, y, 0.029, 0, Math.PI * 2, false);
    gable.holes.push(hole);
  }
  b.add(m.walnut, scaleUV(carve(gable, 0.06, 0.012, 14), 0.8), place(0, 0, -0.27));
  const pad = archPath(new THREE.Shape(), 0.48, 0.59, 1.06, 0, 0.74);
  b.add(m.tapestry, scaleUV(carve(pad, 0.066, 0.026, 14), 1.7), place(0, 0, -0.262));
  for (const s of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const t = (i + 0.5) / 6;
      b.add(m.walnut, new THREE.IcosahedronGeometry(0.019, 1), place(s * lerp(0.315, 0.012, t), lerp(1.31, 1.75, t), -0.268, 0, 0, 0, 1, 1.25, 0.9));
    }
  }
  b.add(m.walnut, spire(), place(0, 1.72, -0.27));
  b.build(group);
}

function closedBook(b: GeoBatch, m: Materials, cover: THREE.Material, at: THREE.Matrix4, w: number, t: number, d: number) {
  const put = (mat: THREE.Material, g: THREE.BufferGeometry, local: THREE.Matrix4) =>
    b.add(mat, g, new THREE.Matrix4().multiplyMatrices(at, local));
  put(cover, new THREE.BoxGeometry(w, 0.005, d), place(0, t - 0.0025, 0));
  put(cover, new THREE.BoxGeometry(w, 0.005, d), place(0, 0.0025, 0));
  put(cover, new THREE.CylinderGeometry(t / 2, t / 2, w, 14, 1, false, 0, Math.PI), place(0, t / 2, d / 2 - 0.002, 0, -Math.PI / 2, Math.PI / 2, 1, 1, 0.42));
  put(m.paper, new THREE.BoxGeometry(w - 0.014, t - 0.01, d - 0.012), place(0, t / 2, -0.003));
  for (const x of [-0.3, -0.1, 0.1, 0.3]) {
    put(m.leaf, new THREE.CylinderGeometry(t / 2 + 0.0007, t / 2 + 0.0007, 0.0022, 14, 1, true, 0, Math.PI), place(x * w, t / 2, d / 2 - 0.002, 0, -Math.PI / 2, Math.PI / 2, 1, 1, 0.42));
  }
}

/** The child's stool, still stacked with books, and the jug whose flowers have long dried. */
function stool(m: Materials, root: THREE.Matrix4, group: THREE.Group) {
  const b = new GeoBatch(root);
  const seat = lathe(
    (p) => {
      p.moveTo(0, 0.445);
      p.lineTo(0.17, 0.445);
      p.quadraticCurveTo(0.21, 0.45, 0.21, 0.467);
      p.quadraticCurveTo(0.21, 0.485, 0.19, 0.485);
      p.lineTo(0, 0.48);
    },
    40,
    4,
  );
  b.add(m.walnut, planarUV(seat, 0.9));
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    const foot = new THREE.Vector3(Math.cos(a) * 0.215, 0.01, Math.sin(a) * 0.215);
    const head = new THREE.Vector3(Math.cos(a) * 0.12, 0.45, Math.sin(a) * 0.12);
    const dir = head.clone().sub(foot);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    const mid = foot.clone().lerp(head, 0.5);
    const leg = lathe(
      (p) => {
        const h = dir.length();
        p.moveTo(0.012, -h / 2);
        p.quadraticCurveTo(0.026, -h * 0.25, 0.018, -h * 0.12);
        p.quadraticCurveTo(0.03, -h * 0.08, 0.02, -h * 0.03);
        p.quadraticCurveTo(0.027, h * 0.25, 0.016, h / 2);
      },
      12,
      5,
    );
    b.add(m.walnut, leg, new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1)));
    const b2 = a + Math.PI / 2;
    b.add(
      m.walnut,
      tube([[Math.cos(a) * 0.18, 0.17, Math.sin(a) * 0.18], [Math.cos(b2) * 0.18, 0.17, Math.sin(b2) * 0.18]], 0.009, 4, 7),
    );
  }

  let y = 0.484;
  const stack: [THREE.Material, number, number, number, number, number, number][] = [
    [m.leatherGreen, 0.33, 0.06, 0.24, 0.12, 0, 0],
    [m.leatherTan, 0.31, 0.042, 0.23, -0.1, 0.008, 0],
    [m.leatherBlue, 0.32, 0.056, 0.235, 0.3, -0.006, 0.006],
    [m.leatherRed, 0.31, 0.05, 0.225, 0.02, 0.004, -0.004],
    [m.leatherGreen, 0.27, 0.038, 0.2, 0.24, 0, 0],
  ];
  for (const [mat, w, t, d, turn, x, z] of stack) {
    closedBook(b, m, mat, place(x, y, z, 0, turn, 0), w, t, d);
    y += t;
  }

  const jug = lathe(
    (p) => {
      p.moveTo(0, 0);
      p.lineTo(0.05, 0);
      p.quadraticCurveTo(0.057, 0.006, 0.046, 0.016);
      p.bezierCurveTo(0.044, 0.034, 0.1, 0.045, 0.102, 0.1);
      p.bezierCurveTo(0.102, 0.152, 0.05, 0.162, 0.047, 0.19);
      p.quadraticCurveTo(0.05, 0.22, 0.073, 0.234);
      p.lineTo(0.069, 0.237);
      p.quadraticCurveTo(0.044, 0.22, 0.042, 0.19);
      p.lineTo(0.044, 0.165);
    },
    36,
    7,
  );
  b.add(m.brass, jug, place(-0.02, y, -0.01));
  for (const s of [-1, 1]) {
    b.add(
      m.brass,
      tube([[s * 0.05, 0.205, 0], [s * 0.093, 0.226, 0], [s * 0.128, 0.185, 0], [s * 0.118, 0.14, 0], [s * 0.098, 0.12, 0]], 0.0055, 18, 7),
      place(-0.02, y, -0.01, 0, 0.5, 0),
    );
  }
  const rand = seeded(812);
  for (let i = 0; i < 13; i++) {
    const a = rand() * Math.PI * 2;
    const reach = 0.05 + rand() * 0.15;
    const h = 0.2 + rand() * 0.2;
    const droop = rand() * 0.07;
    const tip: V3 = [Math.cos(a) * reach, 0.2 + h - droop, Math.sin(a) * reach];
    b.add(
      m.stem,
      tube([[Math.cos(a) * -0.02, 0.05, Math.sin(a) * -0.02], [Math.cos(a) * 0.03, 0.22, Math.sin(a) * 0.03], [tip[0] * 0.75, 0.2 + h * 0.8, tip[2] * 0.75], tip], 0.0014, 12, 4),
      place(-0.02, y, -0.01),
    );
    const buds = 1 + Math.floor(rand() * 4);
    for (let k = 0; k < buds; k++) {
      const o = 0.022 * k;
      b.add(m.stem, new THREE.IcosahedronGeometry(0.006 + rand() * 0.009, 0), place(-0.02 + tip[0] * (1 - o) + (rand() - 0.5) * 0.03, y + tip[1] - o + rand() * 0.012, -0.01 + tip[2] * (1 - o) + (rand() - 0.5) * 0.03, rand() * 3, rand() * 3));
    }
  }
  b.build(group);
}

function candelabrum(m: Materials, group: THREE.Group, wicks: Wick[], x: number, z: number, delay: number) {
  const b = new GeoBatch();
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    const c = Math.cos(a);
    const s = Math.sin(a);
    b.add(m.iron, tube([[0, 0.34, 0], [c * 0.09, 0.27, s * 0.09], [c * 0.17, 0.1, s * 0.17], [c * 0.25, 0.03, s * 0.25], [c * 0.3, 0.025, s * 0.3]], 0.013, 20, 8), place(x, 0, z));
    b.add(m.iron, new THREE.SphereGeometry(0.022, 12, 8), place(x + c * 0.3, 0.024, z + s * 0.3));
  }
  const stem = lathe(
    (p) => {
      p.moveTo(0, 0.24);
      p.lineTo(0.018, 0.25);
      p.quadraticCurveTo(0.045, 0.31, 0.018, 0.36);
      p.lineTo(0.012, 0.72);
      p.quadraticCurveTo(0.036, 0.75, 0.012, 0.78);
      p.lineTo(0.011, 1.14);
      p.quadraticCurveTo(0.042, 1.18, 0.014, 1.22);
      p.lineTo(0.011, 1.38);
    },
    14,
    5,
  );
  b.add(m.iron, stem, place(x, 0, z));
  const cup = () =>
    lathe(
      (p) => {
        p.moveTo(0, 0);
        p.lineTo(0.014, 0);
        p.quadraticCurveTo(0.044, 0.006, 0.05, 0.02);
        p.lineTo(0.045, 0.02);
        p.quadraticCurveTo(0.03, 0.012, 0.018, 0.014);
        p.lineTo(0.02, 0.036);
        p.lineTo(0, 0.036);
      },
      18,
      4,
    );
  const rand = seeded(Math.round(x * 100) + 900);
  const cups: V3[] = [[x, 1.38, z]];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.35;
    const c = Math.cos(a);
    const s = Math.sin(a);
    b.add(m.iron, tube([[0, 1.18, 0], [c * 0.07, 1.1, s * 0.07], [c * 0.16, 1.12, s * 0.16], [c * 0.2, 1.21, s * 0.2], [c * 0.2, 1.28, s * 0.2]], 0.0085, 20, 7), place(x, 0, z));
    cups.push([x + c * 0.2, 1.28, z + s * 0.2]);
  }
  cups.forEach((at, i) => {
    b.add(m.iron, cup(), place(...at));
    candle(b, m, wicks, [at[0], at[1] + 0.03, at[2]], 0.1 + rand() * 0.11, 0.0135, delay < 0 ? -1 : delay + i * 0.22);
  });
  b.build(group);
}

function sconce(b: GeoBatch, m: Materials, wicks: Wick[], x: number, y: number, z: number, nx: number, nz: number) {
  b.add(m.iron, new THREE.CylinderGeometry(0.055, 0.055, 0.02, 18), place(x, y, z, nz ? Math.PI / 2 : 0, 0, nx ? Math.PI / 2 : 0));
  const o = (d: number, h: number): V3 => [x + nx * d, y + h, z + nz * d];
  b.add(m.iron, tube([o(0, 0), o(0.07, -0.05), o(0.15, -0.02), o(0.17, 0.06)], 0.01, 14, 7));
  b.add(m.iron, new THREE.CylinderGeometry(0.05, 0.02, 0.025, 18), place(...o(0.17, 0.065)));
  candle(b, m, wicks, o(0.17, 0.075), 0.15, 0.017, -1);
}

const band = (r: number, w: number, t = 0.004) =>
  lathe((p) => {
    p.moveTo(r - t, -w / 2);
    p.lineTo(r + t, -w / 2);
    p.lineTo(r + t, w / 2);
    p.lineTo(r - t, w / 2);
    p.lineTo(r - t, -w / 2);
  }, 72);

/** An armillary sphere by the window; its inner rings turn very slowly. */
function armillary(m: Materials, group: THREE.Group, x: number, z: number): THREE.Group {
  const b = new GeoBatch(place(x, 0, z));
  const stand = lathe(
    (p) => {
      p.moveTo(0, 0);
      p.lineTo(0.23, 0);
      p.quadraticCurveTo(0.25, 0.02, 0.22, 0.045);
      p.lineTo(0.17, 0.055);
      p.bezierCurveTo(0.05, 0.08, 0.06, 0.2, 0.05, 0.3);
      p.quadraticCurveTo(0.09, 0.36, 0.05, 0.42);
      p.lineTo(0.034, 0.44);
      p.bezierCurveTo(0.03, 0.55, 0.035, 0.62, 0.06, 0.68);
      p.quadraticCurveTo(0.07, 0.7, 0.045, 0.72);
      p.lineTo(0, 0.72);
    },
    32,
    6,
  );
  b.add(m.walnut, stand);
  const cy = 1.13;
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    b.add(m.brass, tube([[c * 0.03, 0.7, s * 0.03], [c * 0.2, 0.78, s * 0.2], [c * 0.37, 0.98, s * 0.37], [c * 0.395, cy, s * 0.395]], 0.008, 20, 7));
  }
  b.add(m.brass, band(0.4, 0.022, 0.012), place(0, cy, 0));
  b.add(m.brass, band(0.365, 0.026), place(0, cy, 0, Math.PI / 2, 0, 0));
  b.build(group);

  const turning = new THREE.Group();
  turning.position.set(x, cy, z);
  turning.rotation.set(0.62, 0, 0.28);
  const r = new GeoBatch();
  r.add(m.brass, band(0.335, 0.022));
  r.add(m.brass, band(0.338, 0.034), place(0, 0, 0, 0.41, 0, 0));
  r.add(m.brass, band(0.33, 0.014), place(0, 0, 0, Math.PI / 2, 0, 0));
  r.add(m.brass, band(0.33, 0.014), place(0, 0, 0, Math.PI / 2, 0, Math.PI / 2));
  for (const s of [-1, 1]) {
    r.add(m.brass, band(0.302, 0.014), place(0, s * 0.137, 0));
    r.add(m.brass, band(0.135, 0.012), place(0, s * 0.303, 0));
  }
  r.add(m.brass, new THREE.CylinderGeometry(0.004, 0.004, 0.7, 8));
  r.add(m.ivory, new THREE.SphereGeometry(0.05, 28, 18));
  const spin = new THREE.Group();
  r.build(spin);
  spin.children.forEach((c) => (c.matrixAutoUpdate = true));
  turning.add(spin);
  group.add(turning);
  return spin;
}

function ladder(b: GeoBatch, m: Materials) {
  const root = place(-2.72, 0.02, -3.7, -0.142, 0, 0);
  const put = (g: THREE.BufferGeometry, local: THREE.Matrix4) => b.add(m.walnut, g, new THREE.Matrix4().multiplyMatrices(root, local));
  for (const s of [-1, 1]) put(timber(0.034, 4.5, 0.066), place(s * 0.24, 2.25, 0));
  for (let i = 0; i < 14; i++) put(timber(0.47, 0.024, 0.052), place(0, 0.32 + i * 0.3, 0));
}

function spectacles(b: GeoBatch, m: Materials) {
  const root = place(0.72, TABLE_Y + 0.003, -0.4, 0, 2.1, 0);
  const put = (g: THREE.BufferGeometry, local: THREE.Matrix4) => b.add(m.brass, g, new THREE.Matrix4().multiplyMatrices(root, local));
  for (const s of [-1, 1]) {
    put(new THREE.TorusGeometry(0.026, 0.0016, 8, 40), place(s * 0.034, 0.024, 0, -0.22, 0, 0));
    put(tube([[s * 0.06, 0.028, -0.002], [s * 0.066, 0.022, -0.03], [s * 0.06, 0.004, -0.11], [s * 0.05, 0.001, -0.135]], 0.0012, 14, 5), place());
  }
  put(tube([[-0.009, 0.028, 0], [0, 0.036, 0.003], [0.009, 0.028, 0]], 0.0015, 10, 6), place());
}

/** A score sheet beside the board. The last line stays empty until the move is made. */
function scoreSheet(m: Materials, group: THREE.Group): THREE.MeshBasicMaterial {
  const paint = (draw: (g: CanvasRenderingContext2D) => void) => {
    const c = document.createElement("canvas");
    c.width = 360;
    c.height = 512;
    const g = c.getContext("2d")!;
    g.font = 'italic 27px "IM Fell DW Pica", Georgia, serif';
    g.fillStyle = "#2a1a12";
    draw(g);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  };
  // Red's knight has just left f6, which is what lets the queen in.
  const moves = ["16.  Bc2   b6", "17.  Rf1   Bb7", "18.  a3    Qc7", "19.  Nf3   Rf8", "20.  Qd3   Nd7"];
  const sheet = paint((g) => {
    g.fillStyle = "#cdbb93";
    g.fillRect(0, 0, 360, 512);
    g.strokeStyle = "rgba(90,60,35,0.35)";
    for (let i = 0; i < 9; i++) {
      g.beginPath();
      g.moveTo(26, 118 + i * 42);
      g.lineTo(334, 118 + i * 42);
      g.stroke();
    }
    g.fillStyle = "#2a1a12";
    g.fillText("Grandmother  v.  me", 58, 62);
    moves.forEach((line, i) => g.fillText(line, 40, 110 + i * 42));
  });
  const ending = paint((g) => {
    g.clearRect(0, 0, 360, 512);
    g.fillText("21.  Qh7  mate!", 40, 110 + moves.length * 42);
  });
  const geometry = new THREE.PlaneGeometry(0.15, 0.213).rotateX(-Math.PI / 2);
  const paper = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ map: sheet, roughness: 0.95 }));
  paper.position.set(-0.42, TABLE_Y + 0.0022, 0.72);
  paper.rotation.y = 0.32;
  paper.receiveShadow = true;
  const material = new THREE.MeshBasicMaterial({ map: ending, transparent: true, opacity: 0, depthWrite: false, color: 0x6a5a4a });
  const line = new THREE.Mesh(geometry, material);
  line.position.copy(paper.position);
  line.position.y += 0.0008;
  line.rotation.copy(paper.rotation);
  group.add(paper, line);
  const pencil = new GeoBatch(place(-0.29, TABLE_Y + 0.005, 0.75, 0, 0.9, 0));
  pencil.add(m.leatherRed, new THREE.CylinderGeometry(0.0042, 0.0042, 0.13, 6), place(0, 0, 0, 0, 0, Math.PI / 2));
  pencil.add(m.paper, new THREE.ConeGeometry(0.0042, 0.016, 6), place(-0.073, 0, 0, 0, 0, Math.PI / 2));
  pencil.build(group);
  return material;
}

export function buildFurniture(m: Materials): Furniture {
  const group = new THREE.Group();
  const wicks: Wick[] = [];

  const solid = new GeoBatch();
  table(solid, m);
  ladder(solid, m);
  spectacles(solid, m);
  solid.build(group);

  gothicChair(m, place(1.5, 0, -0.95, 0, -1.02, 0, 1.1), group);
  stool(m, place(-1.24, 0, -0.62, 0, 0.7, 0, 1.06), group);
  const spheres = armillary(m, group, -3.35, -3.0);

  // Right-hand candelabrum burns; its twin waits for the memory.
  candelabrum(m, group, wicks, 2.15, -3.55, -1);
  candelabrum(m, group, wicks, -1.72, -3.75, 3.1);

  const small = new GeoBatch();
  const stick = lathe(
    (p) => {
      p.moveTo(0, 0);
      p.lineTo(0.056, 0);
      p.quadraticCurveTo(0.062, 0.008, 0.05, 0.014);
      p.quadraticCurveTo(0.02, 0.02, 0.014, 0.04);
      p.quadraticCurveTo(0.026, 0.055, 0.012, 0.068);
      p.lineTo(0.01, 0.1);
      p.quadraticCurveTo(0.024, 0.106, 0.03, 0.118);
      p.lineTo(0.018, 0.12);
      p.lineTo(0.018, 0.134);
      p.lineTo(0, 0.134);
    },
    28,
    5,
  );
  small.add(m.brass, stick, place(-0.73, TABLE_Y, -0.36));
  candle(small, m, wicks, [-0.73, TABLE_Y + 0.13, -0.36], 0.15, 0.0125, -1);

  // Candles along the ledge below the picture, dark until it wakes.
  const rand = seeded(77);
  [-1.12, -0.94, -0.72, -0.34, 0.42, 0.62, 0.88, 1.08].forEach((x, i) => {
    const h = 0.07 + rand() * 0.17;
    candle(small, m, wicks, [x, NICHE.sill + 0.004, ROOM.back + 0.14 + (rand() - 0.5) * 0.12], h, 0.02 + rand() * 0.012, 2.3 + Math.abs(x) * 0.9 + (i % 2) * 0.12);
  });
  sconce(small, m, wicks, ROOM.halfW - 0.16, 2.2, 0.9, -1, 0);
  sconce(small, m, wicks, -ROOM.halfW + 0.16, 2.2, 0.9, 1, 0);
  sconce(small, m, wicks, -1.22, 2.15, ROOM.front - 0.01, 0, -1);
  sconce(small, m, wicks, 1.22, 2.15, ROOM.front - 0.01, 0, -1);
  small.build(group, { cast: false });

  const lastMove = scoreSheet(m, group);
  return { group, wicks, spheres, lastMove };
}
