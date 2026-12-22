import * as THREE from "three";
import { mergeGeometries, mergeVertices, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { BOARD_SPAN, BOARD_Y, COLD, HOME_SQUARE, MARKED_SQUARE, SQ, TABLE_Y, squareToWorld, type Shared } from "./config";
import type { Materials } from "./materials";
import { carve, lathe, place, seeded, timber } from "./util";

export type Kind = "king" | "queen" | "rook" | "bishop" | "knight" | "pawn";
export type Side = "white" | "red";

export interface Piece {
  kind: Kind;
  side: Side;
  /** Where it stands when it is not being carried. */
  home: THREE.Vector3;
  /** Moves over the board; y is the lift above it. */
  root: THREE.Group;
  /** Leans while carried. */
  body: THREE.Mesh;
  /** Invisible and generous, for picking up with a mouse or a fingertip. */
  proxy: THREE.Mesh;
  height: number;
  radius: number;
}

/* ---------------------------------- turning ----------------------------------- */

/** Weighted foot shared by the whole set, in units of one square. */
function foot(p: THREE.Path, r: number) {
  p.moveTo(0, 0);
  p.lineTo(r * 0.95, 0);
  p.quadraticCurveTo(r, 0.004, r, 0.034);
  p.lineTo(r, 0.07);
  p.quadraticCurveTo(r, 0.104, r * 0.93, 0.108);
  p.lineTo(r * 0.885, 0.112);
  p.quadraticCurveTo(r * 0.93, 0.156, r * 0.81, 0.188);
  p.lineTo(r * 0.765, 0.196);
}

function collar(p: THREE.Path, y: number, out: number, h: number, back: number) {
  p.lineTo(out * 0.94, y);
  p.quadraticCurveTo(out * 1.05, y + h / 2, out * 0.94, y + h);
  p.lineTo(back, y + h + 0.01);
}

function warp(g: THREE.BufferGeometry, fn: (v: THREE.Vector3) => void) {
  const pos = g.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    fn(v);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  return g;
}

function join(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const clean = parts.map((g) => {
    const c = g.index ? g.toNonIndexed() : g;
    for (const name of Object.keys(c.attributes)) if (name !== "position" && name !== "normal") c.deleteAttribute(name);
    c.clearGroups();
    return c;
  });
  return mergeGeometries(clean, false)!;
}

function knightHead(): THREE.BufferGeometry {
  const v = (x: number, y: number) => new THREE.Vector2(x, y);
  const s = new THREE.Shape();
  s.moveTo(-0.2, 0.27);
  s.splineThru([
    v(-0.254, 0.4), v(-0.247, 0.46), v(-0.27, 0.53), v(-0.259, 0.6), v(-0.27, 0.67), v(-0.252, 0.74), v(-0.254, 0.81),
    v(-0.224, 0.88), v(-0.215, 0.95), v(-0.172, 1.01), v(-0.148, 1.07), v(-0.082, 1.12),
  ]);
  s.lineTo(-0.036, 1.262);
  s.quadraticCurveTo(0.018, 1.2, 0.026, 1.118);
  s.splineThru([v(0.09, 1.075), v(0.158, 0.985), v(0.222, 0.88), v(0.296, 0.79), v(0.33, 0.725), v(0.318, 0.67), v(0.272, 0.642)]);
  s.lineTo(0.236, 0.655);
  s.splineThru([v(0.21, 0.632), v(0.16, 0.648), v(0.1, 0.696), v(0.044, 0.7), v(0.004, 0.655), v(0.016, 0.578), v(0.092, 0.488), v(0.168, 0.39), v(0.2, 0.27)]);
  s.closePath();
  let g: THREE.BufferGeometry = new THREE.ExtrudeGeometry(s, {
    depth: 0.15,
    bevelEnabled: true,
    bevelThickness: 0.075,
    bevelSize: 0.045,
    bevelOffset: -0.045,
    bevelSegments: 5,
    curveSegments: 5,
  });
  g.translate(0, 0, -0.075);
  warp(g, (p) => {
    const neck = THREE.MathUtils.smoothstep(p.y, 0.3, 1.15);
    const muzzle = THREE.MathUtils.smoothstep(p.x, 0.08, 0.32) * THREE.MathUtils.smoothstep(p.y, 0.55, 0.7);
    p.z *= 1.28 - 0.5 * neck - 0.3 * muzzle;
  });
  g.deleteAttribute("uv");
  g.deleteAttribute("normal");
  g = mergeVertices(g, 1e-4);
  return toCreasedNormals(g, 0.62);
}

function crossPattee(y: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  const arm = 0.078;
  const w = 0.045;
  const n = 0.017;
  s.moveTo(-w, -0.1);
  s.lineTo(w, -0.1);
  s.lineTo(n, -n);
  s.lineTo(arm, -w);
  s.lineTo(arm, w);
  s.lineTo(n, n);
  s.lineTo(w, arm);
  s.lineTo(-w, arm);
  s.lineTo(-n, n);
  s.lineTo(-arm, w);
  s.lineTo(-arm, -w);
  s.lineTo(-n, -n);
  s.closePath();
  return carve(s, 0.05, 0.009).translate(0, y, 0);
}

const SPECS: Record<Kind, { r: number; h: number; make: () => THREE.BufferGeometry }> = {
  pawn: {
    r: 0.3,
    h: 0.9,
    make: () =>
      lathe(
        (p) => {
          foot(p, 0.3);
          p.bezierCurveTo(0.15, 0.24, 0.104, 0.36, 0.09, 0.52);
          collar(p, 0.54, 0.166, 0.036, 0.096);
          p.absarc(0, 0.742, 0.158, -0.9, Math.PI / 2, false);
        },
        40,
        8,
      ),
  },
  rook: {
    r: 0.335,
    h: 1.06,
    make: () => {
      const g = lathe(
        (p) => {
          foot(p, 0.335);
          p.bezierCurveTo(0.2, 0.26, 0.176, 0.4, 0.17, 0.68);
          collar(p, 0.7, 0.232, 0.04, 0.2);
          p.quadraticCurveTo(0.212, 0.81, 0.256, 0.835);
          p.lineTo(0.262, 0.845);
          p.lineTo(0.262, 1.06);
          p.lineTo(0.192, 1.06);
          p.lineTo(0.192, 0.94);
          p.lineTo(0, 0.94);
        },
        60,
        7,
      );
      return warp(g, (v) => {
        if (v.y < 1.02) return;
        const a = ((Math.atan2(v.z, v.x) / (Math.PI * 2) + 1) * 6) % 1;
        if (a > 0.32 && a < 0.72) v.y = 0.955;
      });
    },
  },
  bishop: {
    r: 0.335,
    h: 1.36,
    make: () => {
      const g = lathe(
        (p) => {
          foot(p, 0.335);
          p.bezierCurveTo(0.17, 0.25, 0.115, 0.42, 0.098, 0.74);
          collar(p, 0.76, 0.184, 0.032, 0.11);
          collar(p, 0.81, 0.146, 0.024, 0.1);
          p.bezierCurveTo(0.225, 0.9, 0.215, 1.09, 0.046, 1.245);
          p.absarc(0, 1.3, 0.056, -0.85, Math.PI / 2, false);
        },
        48,
        11,
      );
      // The mitre's cleft.
      return warp(g, (v) => {
        if (v.y < 0.9 || v.y > 1.24 || v.x < 0) return;
        const d = v.x * 0.72 + (v.y - 1.12) * 0.69 - 0.03;
        if (Math.abs(d) < 0.026) {
          v.x *= 0.74;
          v.z *= 0.74;
        }
      });
    },
  },
  knight: {
    r: 0.335,
    h: 1.26,
    make: () =>
      join([
        lathe(
          (p) => {
            foot(p, 0.335);
            p.quadraticCurveTo(0.23, 0.22, 0.24, 0.27);
            p.quadraticCurveTo(0.24, 0.3, 0.2, 0.3);
            p.lineTo(0, 0.3);
          },
          40,
          6,
        ),
        knightHead(),
        ...[-1, 1].map((s) => new THREE.SphereGeometry(0.024, 10, 8).translate(0.078, 0.955, s * 0.1)),
      ]),
  },
  queen: {
    r: 0.375,
    h: 1.58,
    make: () => {
      const g = lathe(
        (p) => {
          foot(p, 0.375);
          p.bezierCurveTo(0.2, 0.26, 0.125, 0.46, 0.106, 0.92);
          collar(p, 0.945, 0.212, 0.036, 0.128);
          collar(p, 1.0, 0.168, 0.026, 0.112);
          p.bezierCurveTo(0.118, 1.16, 0.16, 1.25, 0.226, 1.365);
          p.lineTo(0.206, 1.378);
          p.quadraticCurveTo(0.17, 1.335, 0.146, 1.342);
          p.bezierCurveTo(0.13, 1.41, 0.07, 1.435, 0.04, 1.45);
          p.absarc(0, 1.503, 0.062, -0.9, Math.PI / 2, false);
        },
        72,
        9,
      );
      // Nine points to the coronet.
      return warp(g, (v) => {
        const r = Math.hypot(v.x, v.z);
        if (v.y < 1.27 || r < 0.165) return;
        const k = Math.cos(Math.atan2(v.z, v.x) * 9);
        const w = THREE.MathUtils.smoothstep(v.y, 1.27, 1.37);
        v.y += k * 0.036 * w;
        v.x *= 1 + 0.05 * k * w;
        v.z *= 1 + 0.05 * k * w;
      });
    },
  },
  king: {
    r: 0.385,
    h: 1.82,
    make: () =>
      join([
        lathe(
          (p) => {
            foot(p, 0.385);
            p.bezierCurveTo(0.21, 0.26, 0.135, 0.5, 0.116, 1.0);
            collar(p, 1.025, 0.226, 0.038, 0.14);
            collar(p, 1.083, 0.182, 0.028, 0.122);
            p.bezierCurveTo(0.13, 1.24, 0.165, 1.33, 0.216, 1.44);
            p.quadraticCurveTo(0.226, 1.462, 0.205, 1.476);
            p.bezierCurveTo(0.17, 1.54, 0.08, 1.565, 0.05, 1.58);
            p.quadraticCurveTo(0.06, 1.61, 0.03, 1.62);
            p.lineTo(0, 1.62);
          },
          56,
          8,
        ),
        crossPattee(1.72),
      ]),
  },
};

/* ---------------------------------- position ---------------------------------- */

/** White to play and mate. Every square on the queen's diagonal is open. */
const WHITE: [Kind, string][] = [
  ["king", "g1"], ["queen", "d3"], ["rook", "f1"], ["bishop", "c2"], ["knight", "f3"],
  ["pawn", "a3"], ["pawn", "b2"], ["pawn", "f2"], ["pawn", "g2"], ["pawn", "h2"],
];
const RED: [Kind, string][] = [
  ["king", "g8"], ["rook", "f8"], ["queen", "c7"], ["bishop", "b7"], ["knight", "d7"],
  ["pawn", "a7"], ["pawn", "b6"], ["pawn", "e6"], ["pawn", "f7"], ["pawn", "g7"],
];

const square = (name: string) => squareToWorld("abcdefgh".indexOf(name[0]), Number(name[1]) - 1);

const OVERLAY_FRAGMENT = /* glsl */ `
varying vec2 vPos;
uniform vec2 uMark, uHome, uHover;
uniform float uMarkGlow, uHomeGlow, uHoverGlow, uTrail, uRipple, uTime, uSq;
uniform vec3 uCold;

float outside(vec2 p, vec2 c, float h) { vec2 d = abs(p - c); return max(d.x, d.y) - h; }

void main() {
  float fw = 0.5 * (fwidth(vPos.x) + fwidth(vPos.y));
  float breath = 0.78 + 0.22 * sin(uTime * 1.6);

  float d = outside(vPos, uMark, uSq * 0.5);
  float inside = step(d, 0.0);
  vec2 l = (vPos - uMark) / uSq;
  float edge = 1.0 - smoothstep(0.0022, 0.0022 + fw * 1.5 + 0.0012, abs(d + 0.007));
  float corner = smoothstep(0.14, 0.3, min(abs(l.x), abs(l.y)));
  float pool = inside * (0.13 + 0.34 * exp(-dot(l, l) * 7.0));
  float halo = exp(-max(d, 0.0) * 30.0) * 0.26 * (1.0 - inside);
  float light = (edge * (0.55 + 1.3 * corner) + pool + halo) * breath * uMarkGlow;

  // Ring under the piece that has the move.
  float h = length(vPos - uHome);
  light += (exp(-pow((h - uSq * 0.45) / 0.0052, 2.0)) * 0.9 + exp(-h * h * 260.0) * 0.16) * uHomeGlow * (1.4 - breath * 0.6);

  // A glint runs up the diagonal from the queen to the marked square.
  vec2 path = uMark - uHome;
  float len = length(path);
  vec2 dir = path / len;
  float s = dot(vPos - uHome, dir) / len;
  float off = dot(vPos - uHome, vec2(-dir.y, dir.x));
  float head = fract(uTime * 0.23) * 1.9 - 0.25;
  float comet = smoothstep(head - 0.42, head, s) * smoothstep(head + 0.02, head, s);
  float lane = exp(-pow(off / 0.0105, 2.0));
  light += comet * lane * smoothstep(0.08, 0.2, s) * smoothstep(1.0, 0.9, s) * uTrail * 0.85;

  // Where the carried piece would land.
  float o = outside(vPos, uHover, uSq * 0.5);
  light += (1.0 - smoothstep(0.0014, 0.0014 + fw * 1.5, abs(o + 0.006))) * 0.3 * uHoverGlow;

  // The square rings like a struck glass when the move is made.
  float r = length(vPos - uMark);
  float wave = uRipple * 1.5;
  light += (exp(-pow((r - wave) / 0.03, 2.0)) + 0.5 * exp(-pow((r - wave * 0.62) / 0.02, 2.0))) * smoothstep(0.0, 0.05, uRipple) * pow(1.0 - uRipple, 2.0) * 1.6;

  gl_FragColor = vec4(uCold * light * 1.25, 1.0);
}
`;

const BEAM_FRAGMENT = /* glsl */ `
varying vec3 vN;
varying vec3 vV;
varying float vH;
uniform float uMarkGlow, uTime;
uniform vec3 uCold;
void main() {
  float face = abs(dot(normalize(vN), normalize(vV)));
  float body = pow(face, 2.2);
  float fade = pow(1.0 - vH, 1.7) * smoothstep(0.0, 0.03, vH);
  float drift = 0.86 + 0.14 * sin(uTime * 0.9 + vH * 7.0);
  gl_FragColor = vec4(uCold * body * fade * drift * uMarkGlow * 0.34, 1.0);
}
`;

const CONTACT_FRAGMENT = /* glsl */ `
varying vec2 vUv;
varying float vFade;
void main() {
  float r = length(vUv - 0.5) * 2.0;
  float a = smoothstep(1.0, 0.28, r);
  gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * 0.72 * vFade);
}
`;

export interface ChessSet {
  group: THREE.Group;
  pieces: Piece[];
  queen: Piece;
  king: Piece;
  /** Hinged at the edge of its foot so it can be laid down. */
  kingHinge: THREE.Group;
  overlay: THREE.ShaderMaterial;
  rim: { value: number };
  updateContact: () => void;
}

export function buildChess(m: Materials, shared: Shared, rim: { value: number }): ChessSet {
  const group = new THREE.Group();
  const geometries = {} as Record<Kind, THREE.BufferGeometry>;
  for (const kind of Object.keys(SPECS) as Kind[]) {
    geometries[kind] = SPECS[kind].make().scale(SQ, SQ, SQ);
  }

  // The board itself.
  const slab = new THREE.Mesh(timber(BOARD_SPAN + 0.012, BOARD_Y - TABLE_Y - 0.001, BOARD_SPAN + 0.012), m.polished);
  slab.position.y = (BOARD_Y + TABLE_Y) / 2 - 0.0005;
  slab.castShadow = slab.receiveShadow = true;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_SPAN, BOARD_SPAN).rotateX(-Math.PI / 2), m.board);
  face.position.y = BOARD_Y;
  face.receiveShadow = true;
  group.add(slab, face);

  const rand = seeded(1851);
  const pieces: Piece[] = [];
  const proxyMaterial = new THREE.MeshBasicMaterial();
  const stand = (kind: Kind, side: Side, home: THREE.Vector3): Piece => {
    const spec = SPECS[kind];
    const root = new THREE.Group();
    root.position.copy(home);
    const isQueen = kind === "queen" && side === "white";
    const body = new THREE.Mesh(geometries[kind], side === "red" ? m.red : isQueen ? m.ivoryQueen : m.ivory);
    body.castShadow = body.receiveShadow = true;
    body.rotation.y = kind === "knight" ? (side === "white" ? 1 : -1) * (Math.PI / 2) + (rand() - 0.5) * 0.5 : kind === "king" ? 0 : rand() * 6;
    const height = spec.h * SQ;
    const radius = spec.r * SQ;
    const proxy = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.15, radius * 1.3, height * 1.08, 10), proxyMaterial);
    proxy.position.y = height * 0.52;
    proxy.visible = false;
    root.add(body, proxy);
    group.add(root);
    const piece: Piece = { kind, side, home: home.clone(), root, body, proxy, height, radius };
    pieces.push(piece);
    return piece;
  };
  for (const [kind, at] of WHITE) stand(kind, "white", square(at));
  for (const [kind, at] of RED) stand(kind, "red", square(at));
  const queen = pieces.find((p) => p.kind === "queen" && p.side === "white")!;
  const king = pieces.find((p) => p.kind === "king" && p.side === "red")!;

  // The red king pivots on the rim of its foot.
  const kingHinge = new THREE.Group();
  kingHinge.position.x = king.radius;
  king.body.position.x = -king.radius;
  king.root.remove(king.body);
  kingHinge.add(king.body);
  king.root.add(kingHinge);

  // Pieces already taken, set beside the board.
  const taken: [Kind, Side, number, number, boolean][] = [
    ["pawn", "red", -0.7, 0.14, false], ["pawn", "red", -0.76, 0.27, false], ["knight", "red", -0.685, 0.38, false],
    ["rook", "red", -0.6, 0.52, true], ["pawn", "white", 0.12, -0.72, false], ["bishop", "white", 0.25, -0.745, false],
    ["pawn", "white", -0.02, -0.74, false], ["rook", "white", -0.17, -0.71, false],
  ];
  for (const [kind, side, x, z, fallen] of taken) {
    const mesh = new THREE.Mesh(geometries[kind], side === "red" ? m.red : m.ivory);
    mesh.position.set(x, TABLE_Y + (fallen ? SPECS[kind].r * SQ * 0.98 : 0), z);
    mesh.rotation.set(fallen ? Math.PI / 2 - 0.04 : 0, rand() * 6, fallen ? 0.5 : 0);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }

  // Soft contact shadow under every foot.
  const spots = [...pieces.map((p) => ({ p, x: 0, z: 0, y: BOARD_Y, r: p.radius })), ...taken.map(([k, , x, z]) => ({ p: null, x, z, y: TABLE_Y, r: SPECS[k].r * SQ }))];
  const fade = new Float32Array(spots.length).fill(1);
  const contactGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const fadeAttribute = new THREE.InstancedBufferAttribute(fade, 1);
  contactGeometry.setAttribute("aFade", fadeAttribute);
  const contact = new THREE.InstancedMesh(
    contactGeometry,
    new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute float aFade;
        varying vec2 vUv;
        varying float vFade;
        void main() {
          vUv = uv;
          vFade = aFade;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: CONTACT_FRAGMENT,
      transparent: true,
      depthWrite: false,
    }),
    spots.length,
  );
  contact.frustumCulled = false;
  contact.renderOrder = 2;
  const updateContact = () => {
    spots.forEach((s, i) => {
      const x = s.p ? s.p.root.position.x : s.x;
      const z = s.p ? s.p.root.position.z : s.z;
      const lift = s.p ? Math.max(0, s.p.root.position.y - BOARD_Y) : 0;
      const size = s.r * 2 * (1.5 + lift * 6);
      contact.setMatrixAt(i, place(x, s.y + 0.0012, z, 0, 0, 0, size));
      fade[i] = 1 / (1 + lift * 26);
    });
    contact.instanceMatrix.needsUpdate = true;
    fadeAttribute.needsUpdate = true;
  };
  updateContact();
  group.add(contact);

  // Moonlight drawn on the board: the marked square, the queen's ring, the path.
  const mark = squareToWorld(MARKED_SQUARE.file, MARKED_SQUARE.rank);
  const home = squareToWorld(HOME_SQUARE.file, HOME_SQUARE.rank);
  const overlay = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec2 vPos;
      void main() {
        vPos = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: OVERLAY_FRAGMENT,
    uniforms: {
      uMark: { value: new THREE.Vector2(mark.x, mark.z) },
      uHome: { value: new THREE.Vector2(home.x, home.z) },
      uHover: { value: new THREE.Vector2() },
      uMarkGlow: { value: 1 },
      uHomeGlow: { value: 1 },
      uHoverGlow: { value: 0 },
      uTrail: { value: 1 },
      uRipple: { value: 0 },
      uTime: shared.time,
      uSq: { value: SQ },
      uCold: { value: COLD },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const film = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_SPAN, BOARD_SPAN).rotateX(-Math.PI / 2), overlay);
  film.position.y = BOARD_Y + 0.002;
  film.renderOrder = 3;
  group.add(film);

  const beamGeometry = new THREE.CylinderGeometry(SQ * 0.46, SQ * 0.46, 1, 40, 1, true).translate(0, 0.5, 0);
  const beam = new THREE.Mesh(
    beamGeometry,
    new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        varying vec3 vN;
        varying vec3 vV;
        varying float vH;
        void main() {
          vH = position.y;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vN = normalMatrix * normal;
          vV = -mv.xyz;
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: BEAM_FRAGMENT,
      uniforms: { uMarkGlow: overlay.uniforms.uMarkGlow, uTime: shared.time, uCold: { value: COLD } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    }),
  );
  beam.position.copy(mark);
  beam.scale.y = 0.62;
  beam.renderOrder = 4;
  group.add(beam);

  return { group, pieces, queen, king, kingHinge, overlay, rim, updateContact };
}

/* ------------------------------ reusable pieces ------------------------------
 * Additive exports used by the multiplayer scene. The puzzle above is untouched:
 * it still builds its own fixed position, its overlay and its beam.
 * -------------------------------------------------------------------------- */

/** Cached piece geometry and metrics, scaled to the board, shared by every piece. */
export interface PieceKit {
  geometry(kind: Kind): THREE.BufferGeometry;
  metrics(kind: Kind): { height: number; radius: number };
  dispose(): void;
}

export function createPieceKit(): PieceKit {
  const cache = new Map<Kind, THREE.BufferGeometry>();
  const geometry = (kind: Kind) => {
    let g = cache.get(kind);
    if (!g) {
      g = SPECS[kind].make().scale(SQ, SQ, SQ);
      cache.set(kind, g);
    }
    return g;
  };
  return {
    geometry,
    metrics: (kind) => ({ height: SPECS[kind].h * SQ, radius: SPECS[kind].r * SQ }),
    dispose: () => {
      for (const g of cache.values()) g.dispose();
      cache.clear();
    },
  };
}
