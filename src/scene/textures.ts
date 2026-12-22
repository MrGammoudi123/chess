import * as THREE from "three";
import { BOARD_BORDER, BOARD_SPAN, SQ } from "./config";
import { seeded } from "./util";

/* -------------------------------------------------------------------------- */
/*  Surfaces baked on the GPU: every material is a small, tileable program.    */
/* -------------------------------------------------------------------------- */

const NOISE = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform int uMode;
uniform float uTexel;
uniform float uStrength;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p, vec2 per) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash12(mod(i, per)), b = hash12(mod(i + vec2(1.0, 0.0), per));
  float c = hash12(mod(i + vec2(0.0, 1.0), per)), d = hash12(mod(i + vec2(1.0, 1.0), per));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p, vec2 per) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p, per); p *= 2.0; per *= 2.0; a *= 0.5; }
  return s;
}
`;

const MAIN = /* glsl */ `
void main() {
  vec3 col; float h; float rough;
  surface(vUv, col, h, rough);
  if (uMode == 0) { gl_FragColor = vec4(col, 1.0); return; }
  if (uMode == 2) { gl_FragColor = vec4(0.0, clamp(rough, 0.04, 1.0), 0.0, 1.0); return; }
  vec3 c2; float hx, hy, r2;
  surface(vUv + vec2(uTexel, 0.0), c2, hx, r2);
  surface(vUv + vec2(0.0, uTexel), c2, hy, r2);
  vec3 n = normalize(vec3((h - hx) / uTexel * uStrength, (h - hy) / uTexel * uStrength, 1.0));
  gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
}
`;

/** Coursed ashlar: six rows of blocks of uneven length, tooled faces, lime mortar. */
const STONE = /* glsl */ `
float joint(float c, float r) { return 0.36 * (hash12(vec2(mod(c, 4.0), r + 31.0)) - 0.5); }
void surface(vec2 uv, out vec3 col, out float h, out float rough) {
  vec2 warp = vec2(fbm(uv * 14.0, vec2(14.0)), fbm(uv * 14.0 + 5.2, vec2(14.0))) - 0.5;
  vec2 p = (uv + warp * 0.012) * vec2(4.0, 6.0);
  float row = floor(p.y), r = mod(row, 6.0);
  float x = p.x + hash12(vec2(r, 17.0));
  float c = floor(x);
  float L = c + joint(c, r), R = c + 1.0 + joint(c + 1.0, r);
  if (x < L) { c -= 1.0; R = L; L = c + joint(c, r); }
  else if (x > R) { c += 1.0; L = R; R = c + 1.0 + joint(c + 1.0, r); }
  float edge = min(min(x - L, R - x) / 4.0, min(fract(p.y), 1.0 - fract(p.y)) / 6.0);
  float id = hash12(vec2(mod(c, 4.0) + 3.0, r + 5.0));
  float id2 = hash12(vec2(mod(c, 4.0) + 9.0, r + 1.0));
  float grain = fbm(uv * 44.0, vec2(44.0));
  float cloud = fbm(uv * 5.0 + id * 3.0, vec2(5.0));
  float pits = smoothstep(0.66, 0.78, fbm(uv * 70.0 + 3.0, vec2(70.0)));
  float block = smoothstep(0.0004, 0.0058, edge + (grain - 0.5) * 0.0062);
  h = block * (0.42 + 0.16 * id) + grain * (0.14 + 0.2 * block) - pits * 0.14 * block;
  vec3 stone = mix(vec3(0.205, 0.212, 0.222), vec3(0.345, 0.33, 0.30), id * 0.65 + cloud * 0.45);
  stone = mix(stone, vec3(0.27, 0.235, 0.19), smoothstep(0.72, 1.0, id2) * 0.55);
  stone *= 0.62 + 0.7 * grain;
  stone *= 0.66 + 0.62 * cloud;
  stone *= 0.84 + 0.3 * id2;
  stone *= 1.0 - 0.3 * pits;
  vec3 mortar = vec3(0.168, 0.162, 0.15) * (0.6 + 0.75 * grain);
  col = mix(mortar, stone, block);
  rough = mix(0.97, 0.76 + 0.2 * grain, block);
}
`;

/** Worn marble floor: slate and limestone, laid as a checker that echoes the board. */
const FLOOR = /* glsl */ `
void surface(vec2 uv, out vec3 col, out float h, out float rough) {
  vec2 p = uv * 4.0, c = floor(p), f = fract(p);
  float checker = mod(c.x + c.y, 2.0);
  float id = hash12(mod(c, 4.0) + 11.0);
  vec2 e2 = min(f, 1.0 - f);
  float edge = min(e2.x, e2.y);
  vec2 q = uv + floor(id * 9.0) / 9.0;
  vec2 w = vec2(fbm(q * 6.0, vec2(6.0)), fbm(q * 6.0 + 3.7, vec2(6.0)));
  float cloud = fbm(q * 9.0 + w * 2.4, vec2(9.0));
  float vein = pow(1.0 - abs(2.0 * fbm(q * 5.0 + w * 3.4, vec2(5.0)) - 0.96), 10.0);
  vec3 dark = mix(vec3(0.026, 0.031, 0.037), vec3(0.06, 0.067, 0.074), cloud);
  vec3 pale = mix(vec3(0.17, 0.165, 0.152), vec3(0.33, 0.315, 0.28), cloud);
  col = mix(dark, pale, checker);
  col = mix(col, mix(vec3(0.16, 0.165, 0.17), vec3(0.14, 0.13, 0.12), checker), vein * 0.5);
  float joint = smoothstep(0.004, 0.016, edge);
  float scuff = fbm(uv * 34.0, vec2(34.0));
  col *= mix(0.2, 1.0, joint) * (0.78 + 0.4 * id);
  h = joint * 0.7 + id * 0.06 + scuff * 0.045;
  rough = mix(0.92, 0.24 + 0.42 * scuff + 0.1 * cloud, joint);
}
`;

/** Old walnut, grain running along u. */
const WALNUT = /* glsl */ `
void surface(vec2 uv, out vec3 col, out float h, out float rough) {
  float warp = fbm(uv * vec2(3.0, 5.0), vec2(3.0, 5.0));
  float rings = 0.5 + 0.5 * sin(6.28318 * (uv.y * 18.0 + warp * 5.0));
  rings = pow(rings, 2.2);
  float fibre = fbm(vec2(uv.x * 9.0, uv.y * 170.0 + warp * 8.0), vec2(9.0, 170.0));
  float pores = smoothstep(0.6, 0.86, vnoise(vec2(uv.x * 26.0, uv.y * 460.0), vec2(26.0, 460.0)));
  float t = clamp(rings * 0.34 + fibre * 0.95 - 0.12, 0.0, 1.0);
  col = mix(vec3(0.056, 0.0285, 0.0165), vec3(0.142, 0.073, 0.038), t);
  col *= 0.7 + 0.62 * warp;
  col *= 1.0 - 0.34 * pores;
  h = fibre * 0.5 - pores * 0.55 + rings * 0.12;
  rough = 0.36 + 0.26 * fibre + 0.22 * pores;
}
`;

/**
 * Gilded moulding. u repeats along the frame; v crosses it from the sight edge
 * to the wall: a cove of leaves, a rope, then a plain fillet.
 */
const GILT = /* glsl */ `
void surface(vec2 uv, out vec3 col, out float h, out float rough) {
  float v = uv.y;
  float ly = clamp((v - 0.13) / 0.45, 0.0, 1.0);
  float lx = abs(fract(uv.x * 2.0) - 0.5) * 2.0;
  float outline = sin(ly * 2.2 + 0.3) * 0.98 + 0.09 * sin(ly * 24.0);
  float leaf = smoothstep(0.0, 0.2, outline - lx);
  float rib = smoothstep(0.12, 0.0, lx);
  float veins = 0.5 + 0.5 * sin((ly * 5.0 - lx * 1.5) * 6.28318);
  float cove = smoothstep(0.10, 0.14, v) * smoothstep(0.62, 0.58, v);
  float H = cove * (0.12 + leaf * (0.42 + 0.26 * rib + 0.2 * veins * (1.0 - rib)));
  float rv = clamp((v - 0.65) / 0.19, 0.0, 1.0);
  float inRope = smoothstep(0.0, 0.1, rv) * smoothstep(1.0, 0.9, rv);
  H += inRope * (0.3 + 0.62 * pow(abs(sin(3.14159 * (uv.x * 5.0 + rv * 1.3))), 0.6));
  H += smoothstep(0.88, 0.9, v) * 0.5 + smoothstep(0.09, 0.06, v) * 0.6;
  float wear = fbm(uv * vec2(12.0, 24.0), vec2(12.0, 24.0));
  float cavity = smoothstep(0.02, 0.6, H);
  h = H * 0.8 + wear * 0.06;
  col = mix(vec3(0.2, 0.085, 0.032), vec3(0.88, 0.6, 0.25), cavity);
  col = mix(col, vec3(0.36, 0.13, 0.06), smoothstep(0.6, 0.76, wear) * 0.55);
  rough = mix(0.72, 0.32, cavity) + 0.28 * (wear - 0.5);
}
`;

export interface Surface {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

const SOURCES = { stone: STONE, floor: FLOOR, walnut: WALNUT, gilt: GILT } as const;

export class SurfaceBaker {
  readonly targets: THREE.WebGLRenderTarget[] = [];
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private readonly scene = new THREE.Scene().add(this.quad);

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly size: number,
  ) {}

  bake(name: keyof typeof SOURCES, strength: number): Surface {
    const material = new THREE.ShaderMaterial({
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: NOISE + SOURCES[name] + MAIN,
      uniforms: {
        uMode: { value: 0 },
        uTexel: { value: 1 / this.size },
        uStrength: { value: strength },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad.material = material;
    const render = (mode: number, colorSpace: THREE.ColorSpace) => {
      const target = new THREE.WebGLRenderTarget(this.size, this.size, {
        depthBuffer: false,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        anisotropy: Math.min(8, this.renderer.capabilities.getMaxAnisotropy()),
        colorSpace,
      });
      material.uniforms.uMode.value = mode;
      this.renderer.setRenderTarget(target);
      this.renderer.render(this.scene, this.camera);
      this.targets.push(target);
      return target.texture;
    };
    const surface: Surface = {
      map: render(0, THREE.SRGBColorSpace),
      normalMap: render(1, THREE.NoColorSpace),
      roughnessMap: render(2, THREE.NoColorSpace),
    };
    this.renderer.setRenderTarget(null);
    material.dispose();
    return surface;
  }

  finish() {
    this.quad.geometry.dispose();
  }

  dispose() {
    this.targets.forEach((t) => t.dispose());
  }
}

/* -------------------------------------------------------------------------- */
/*  Painted textures: things with a drawn pattern.                             */
/* -------------------------------------------------------------------------- */

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")!];
}

function toTexture(c: HTMLCanvasElement, anisotropy: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

const rgb = (r: number, g: number, b: number, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${a})`;

/** The inlaid board: ivory-stained maple and oxblood squares, with lettered edges. */
export function paintBoard(size: number, anisotropy: number): THREE.CanvasTexture {
  const [c, g] = canvas(size, size);
  const rand = seeded(64);
  const m = size / BOARD_SPAN;
  const edge = BOARD_BORDER * m;
  const sq = SQ * m;

  const grain = (x: number, y: number, w: number, h: number, along: boolean, tone: string, n: number) => {
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.strokeStyle = tone;
    for (let i = 0; i < n; i++) {
      g.globalAlpha = 0.05 + rand() * 0.16;
      g.lineWidth = (0.4 + rand() * 1.9) * (size / 2048);
      const o = rand() * (along ? h : w);
      const bow = (rand() - 0.5) * sq * 0.18;
      g.beginPath();
      if (along) {
        g.moveTo(x, y + o);
        g.quadraticCurveTo(x + w / 2, y + o + bow, x + w, y + o + bow * 0.3);
      } else {
        g.moveTo(x + o, y);
        g.quadraticCurveTo(x + o + bow, y + h / 2, x + o + bow * 0.3, y + h);
      }
      g.stroke();
    }
    g.restore();
  };

  g.fillStyle = "#29150e";
  g.fillRect(0, 0, size, size);
  grain(0, 0, size, edge, true, "#5a3222", 46);
  grain(0, size - edge, size, edge, true, "#5a3222", 46);
  grain(0, edge, edge, size - edge * 2, false, "#5a3222", 46);
  grain(size - edge, edge, edge, size - edge * 2, false, "#5a3222", 46);

  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const x = edge + f * sq;
      const y = size - edge - (r + 1) * sq;
      const dark = (f + r) % 2 === 0;
      const k = 0.88 + rand() * 0.22;
      g.fillStyle = dark ? rgb(88 * k, 22 * k, 21 * k) : rgb(214 * k, 187 * k, 140 * k);
      g.fillRect(x, y, sq + 1, sq + 1);
      grain(x, y, sq, sq, (f + r) % 2 === 0, dark ? "#1d0504" : "#7a5528", 34);
    }
  }

  g.strokeStyle = "rgba(18,8,5,0.75)";
  g.lineWidth = size / 1100;
  for (let i = 0; i <= 8; i++) {
    g.beginPath();
    g.moveTo(edge + i * sq, edge);
    g.lineTo(edge + i * sq, size - edge);
    g.moveTo(edge, edge + i * sq);
    g.lineTo(size - edge, edge + i * sq);
    g.stroke();
  }
  g.strokeStyle = "#b98d4c";
  g.lineWidth = size / 420;
  g.strokeRect(edge - size / 190, edge - size / 190, size - 2 * edge + size / 95, size - 2 * edge + size / 95);
  g.lineWidth = size / 900;
  g.strokeRect(size / 120, size / 120, size - size / 60, size - size / 60);

  g.fillStyle = "#cba768";
  g.font = `${0.041 * m}px "IM Fell DW Pica", Georgia, serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (let i = 0; i < 8; i++) {
    const at = edge + (i + 0.5) * sq;
    const file = "abcdefgh"[i];
    const rank = String(8 - i);
    g.fillText(file, at, size - edge * 0.47);
    g.fillText(rank, edge * 0.47, at);
    g.save();
    g.translate(at, edge * 0.47);
    g.rotate(Math.PI);
    g.fillText(file, 0, 0);
    g.restore();
    g.fillText(rank, size - edge * 0.47, at);
  }
  return toTexture(c, anisotropy);
}

/** A knotted carpet: indigo border of palmettes, madder field, lobed medallion. */
export function paintRug(anisotropy: number): THREE.CanvasTexture {
  const W = 1024;
  const H = 1280;
  const [c, g] = canvas(W, H);
  const rand = seeded(1873);
  const MADDER = "#6a1f1a";
  const INDIGO = "#18223c";
  const OCHRE = "#a9763a";
  const IVORY = "#cdb58a";
  const MOSS = "#3d4a33";
  const ROSE = "#a5473a";

  const petals = (x: number, y: number, r: number, n: number, tone: string, core: string, turn = 0) => {
    g.fillStyle = tone;
    for (let i = 0; i < n; i++) {
      const a = turn + (i / n) * Math.PI * 2;
      g.beginPath();
      g.ellipse(x + Math.cos(a) * r * 0.58, y + Math.sin(a) * r * 0.58, r * 0.46, r * 0.23, a, 0, Math.PI * 2);
      g.fill();
    }
    g.fillStyle = core;
    g.beginPath();
    g.arc(x, y, r * 0.26, 0, Math.PI * 2);
    g.fill();
  };
  const band = (inset: number, width: number, tone: string) => {
    g.strokeStyle = tone;
    g.lineWidth = width;
    g.strokeRect(inset + width / 2, inset + width / 2, W - inset * 2 - width, H - inset * 2 - width);
  };
  const lobed = (x: number, y: number, rx: number, ry: number, lobes: number, depth: number, tone: string) => {
    g.fillStyle = tone;
    g.beginPath();
    for (let i = 0; i <= 240; i++) {
      const a = (i / 240) * Math.PI * 2;
      const k = 1 - depth * Math.abs(Math.sin((a * lobes) / 2));
      const px = x + Math.cos(a) * rx * k;
      const py = y + Math.sin(a) * ry * k;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.fill();
  };

  g.fillStyle = MADDER;
  g.fillRect(0, 0, W, H);

  const vine = (x0: number, y0: number, x1: number, y1: number, n: number, sway: number) => {
    g.strokeStyle = MOSS;
    g.lineWidth = 3;
    g.beginPath();
    const len = Math.hypot(x1 - x0, y1 - y0);
    const nx = -(y1 - y0) / len;
    const ny = (x1 - x0) / len;
    for (let i = 0; i <= 200; i++) {
      const t = i / 200;
      const o = Math.sin(t * Math.PI * n) * sway;
      const px = x0 + (x1 - x0) * t + nx * o;
      const py = y0 + (y1 - y0) * t + ny * o;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.stroke();
  };

  // Field: a close lattice of small flowers.
  for (let y = 186, row = 0; y < H - 176; y += 27, row++) {
    for (let x = 184 + (row % 2) * 17; x < W - 176; x += 34) {
      const k = (row * 3 + Math.round(x / 34)) % 5;
      petals(x, y, k === 0 ? 11 : 7, k === 0 ? 6 : 4, [OCHRE, "#7f3328", MOSS, "#83332a", "#3a2a3a"][k], k === 0 ? INDIGO : "#8d5a3a", rand());
    }
  }

  // Corner spandrels.
  for (const [x, y] of [[176, 176], [W - 176, 176], [176, H - 176], [W - 176, H - 176]]) {
    g.save();
    g.beginPath();
    g.rect(176, 176, W - 352, H - 352);
    g.clip();
    lobed(x, y, 206, 246, 20, 0.12, OCHRE);
    lobed(x, y, 199, 238, 20, 0.12, INDIGO);
    lobed(x, y, 176, 212, 20, 0.12, "#2a2740");
    for (let i = 0; i < 90; i++) {
      const a = rand() * Math.PI * 2;
      const d = 16 + Math.sqrt(rand()) * 160;
      petals(x + Math.cos(a) * d, y + Math.sin(a) * d * 1.18, 6 + rand() * 6, 5, [OCHRE, ROSE, MOSS][i % 3], IVORY, a);
    }
    g.restore();
  }

  // Medallion, ring within ring.
  lobed(W / 2, H / 2, 252, 322, 24, 0.09, OCHRE);
  lobed(W / 2, H / 2, 244, 313, 24, 0.09, INDIGO);
  for (let i = 0; i < 40; i++) {
    const a = ((i + 0.5) / 40) * Math.PI * 2;
    petals(W / 2 + Math.cos(a) * 205, H / 2 + Math.sin(a) * 264, i % 2 ? 11 : 16, i % 2 ? 4 : 6, i % 2 ? MOSS : ROSE, IVORY, a);
  }
  lobed(W / 2, H / 2, 176, 228, 20, 0.1, IVORY);
  lobed(W / 2, H / 2, 169, 220, 20, 0.1, "#4f1814");
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    petals(W / 2 + Math.cos(a) * 134, H / 2 + Math.sin(a) * 178, i % 2 ? 14 : 10, 6, i % 2 ? OCHRE : MOSS, IVORY, a);
  }
  lobed(W / 2, H / 2, 98, 130, 16, 0.12, OCHRE);
  lobed(W / 2, H / 2, 91, 122, 16, 0.12, INDIGO);
  petals(W / 2, H / 2, 74, 16, ROSE, INDIGO);
  petals(W / 2, H / 2, 46, 10, IVORY, MADDER);
  petals(W / 2, H / 2, 24, 6, OCHRE, INDIGO);

  // Borders, from the outside in.
  band(0, 176, INDIGO);
  band(0, 14, "#0d1322");
  band(14, 7, OCHRE);
  band(23, 22, MADDER);
  band(47, 4, IVORY);
  band(126, 4, IVORY);
  band(132, 24, MADDER);
  band(158, 5, OCHRE);
  band(166, 10, "#0d1322");
  const along = (n: number, draw: (t: number, i: number) => void) => {
    for (let i = 0; i < n; i++) draw((i + 0.5) / n, i);
  };
  vine(60, 87, W - 60, 87, 26, 17);
  vine(60, H - 87, W - 60, H - 87, 26, 17);
  vine(87, 60, 87, H - 60, 34, 17);
  vine(W - 87, 60, W - 87, H - 60, 34, 17);
  const motif = (x: number, y: number, i: number, turn: number) => {
    petals(x, y, i % 2 ? 13 : 24, i % 2 ? 5 : 9, i % 2 ? "#566246" : ROSE, i % 2 ? OCHRE : IVORY, turn);
    if (!(i % 2)) petals(x, y, 13, 6, OCHRE, MADDER, turn + 0.3);
  };
  along(27, (t, i) => {
    motif(75 + t * (W - 150), 87, i, 0);
    motif(75 + t * (W - 150), H - 87, i, 0);
  });
  along(35, (t, i) => {
    motif(87, 75 + t * (H - 150), i, Math.PI / 2);
    motif(W - 87, 75 + t * (H - 150), i, Math.PI / 2);
  });
  along(74, (t, i) => {
    const tone = i % 3 ? OCHRE : IVORY;
    for (const y of [34, H - 34, 144, H - 144]) petals(28 + t * (W - 56), y, 7, 4, tone, INDIGO, 0.8);
  });
  along(92, (t, i) => {
    const tone = i % 3 ? OCHRE : IVORY;
    for (const x of [34, W - 34, 144, W - 144]) petals(x, 28 + t * (H - 56), 7, 4, tone, INDIGO, 0.8);
  });

  // A century of sun has drawn the dyes together.
  g.globalAlpha = 0.2;
  g.fillStyle = "#6b4636";
  g.fillRect(0, 0, W, H);
  g.globalAlpha = 1;

  // Knots, abrash and wear.
  const [n, ng] = canvas(256, 256);
  const img = ng.createImageData(256, 256);
  for (let i = 0; i < img.data.length; i += 4) {
    const knot = 128 + (rand() - 0.5) * 120;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = knot;
    img.data[i + 3] = 255;
  }
  ng.putImageData(img, 0, 0);
  g.globalCompositeOperation = "overlay";
  g.globalAlpha = 0.5;
  g.fillStyle = g.createPattern(n, "repeat")!;
  g.fillRect(0, 0, W, H);
  g.globalAlpha = 0.16;
  for (let y = 0; y < H; y += 7) {
    g.fillStyle = rand() > 0.5 ? "#fff" : "#000";
    g.fillRect(0, y, W, 2 + rand() * 16);
  }
  g.globalAlpha = 1;
  g.globalCompositeOperation = "source-over";
  return toTexture(c, anisotropy);
}

/** Flowered tapestry for the grandmother's chair. */
export function paintTapestry(anisotropy: number): THREE.CanvasTexture {
  const S = 512;
  const [c, g] = canvas(S, S);
  const rand = seeded(1888);
  g.fillStyle = "#8a6c3b";
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 90; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const r = 10 + rand() * 20;
    const tone = ["#7d2b22", "#94482c", "#4c5a34", "#5c2a24", "#b3924f"][Math.floor(rand() * 5)];
    for (const ox of [-S, 0, S]) {
      for (const oy of [-S, 0, S]) {
        g.fillStyle = tone;
        g.globalAlpha = 0.85;
        for (let p = 0; p < 6; p++) {
          const a = (p / 6) * Math.PI * 2 + i;
          g.beginPath();
          g.ellipse(x + ox + Math.cos(a) * r * 0.6, y + oy + Math.sin(a) * r * 0.6, r * 0.45, r * 0.24, a, 0, 7);
          g.fill();
        }
      }
    }
  }
  g.globalAlpha = 0.18;
  for (let y = 0; y < S; y += 2) {
    g.fillStyle = rand() > 0.5 ? "#000" : "#e0c890";
    g.fillRect(0, y, S, 1);
  }
  g.globalAlpha = 1;
  const t = toTexture(c, anisotropy);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Vertical falloff used to make wax glow just beneath a flame. */
export function paintWaxGlow(): THREE.CanvasTexture {
  const [c, g] = canvas(4, 64);
  const ramp = g.createLinearGradient(0, 0, 0, 64);
  ramp.addColorStop(0, "#ffffff");
  ramp.addColorStop(0.18, "#b0a090");
  ramp.addColorStop(0.55, "#2c241c");
  ramp.addColorStop(1, "#0a0806");
  g.fillStyle = ramp;
  g.fillRect(0, 0, 4, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
