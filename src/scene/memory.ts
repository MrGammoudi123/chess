import * as THREE from "three";
import { mergeVertices, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { PICTURE, type Shared } from "./config";
import type { Materials } from "./materials";
import { GeoBatch, place, seeded } from "./util";

/** Moulding section: distance outwards from the sight edge, height off the wall. */
const SECTION: [number, number][] = [
  [0, 0.028], [0.004, 0.05], [0.014, 0.06], [0.026, 0.058], [0.032, 0.046], [0.05, 0.047], [0.08, 0.058], [0.112, 0.08],
  [0.14, 0.11], [0.158, 0.136], [0.166, 0.146], [0.18, 0.158], [0.2, 0.164], [0.218, 0.158], [0.229, 0.144], [0.236, 0.128],
  [0.252, 0.122], [0.27, 0.11], [0.282, 0.088], [0.286, 0.03], [0.286, 0],
];

const FRAME_WIDTH = 0.286;

function mouldingGeometry(w: number, h: number): THREE.BufferGeometry {
  const lengths: number[] = [0];
  for (let i = 1; i < SECTION.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(SECTION[i][0] - SECTION[i - 1][0], SECTION[i][1] - SECTION[i - 1][1]));
  }
  const total = lengths[lengths.length - 1];
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const sides = [
    { along: [1, 0], out: [0, -1], a: w / 2, b: h / 2 },
    { along: [0, 1], out: [1, 0], a: h / 2, b: w / 2 },
    { along: [-1, 0], out: [0, 1], a: w / 2, b: h / 2 },
    { along: [0, -1], out: [-1, 0], a: h / 2, b: w / 2 },
  ];
  for (const { along, out, a, b } of sides) {
    const start = position.length / 3;
    const repeat = Math.max(1, Math.round((a * 2) / 0.21));
    SECTION.forEach(([d, z], i) => {
      const p = SECTION[Math.max(0, i - 1)];
      const n = SECTION[Math.min(SECTION.length - 1, i + 1)];
      const dd = n[0] - p[0];
      const dz = n[1] - p[1];
      const len = Math.hypot(dd, dz) || 1;
      for (const e of [-1, 1]) {
        const t = e * (a + d);
        const o = b + d;
        position.push(along[0] * t + out[0] * o, along[1] * t + out[1] * o, z);
        normal.push((-dz / len) * out[0], (-dz / len) * out[1], dd / len);
        uv.push((t / (a * 2)) * repeat, lengths[i] / total);
      }
      if (i > 0) {
        const k = start + i * 2;
        index.push(k - 2, k, k - 1, k, k + 1, k - 1);
      }
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  // Face the triangles the way the normals point.
  const pa = new THREE.Vector3();
  const pb = new THREE.Vector3();
  const pc = new THREE.Vector3();
  const nn = new THREE.Vector3();
  for (let i = 0; i < index.length; i += 3) {
    pa.fromArray(position, index[i] * 3);
    pb.fromArray(position, index[i + 1] * 3);
    pc.fromArray(position, index[i + 2] * 3);
    nn.fromArray(normal, index[i] * 3).add(new THREE.Vector3().fromArray(normal, index[i + 2] * 3));
    if (pb.sub(pa).cross(pc.sub(pa)).dot(nn) < 0) [index[i + 1], index[i + 2]] = [index[i + 2], index[i + 1]];
  }
  g.setIndex(index);
  return g;
}

function buildFrame(m: Materials): THREE.Group {
  const group = new THREE.Group();
  const { width: w, height: h } = PICTURE;
  const batch = new GeoBatch();
  batch.add(m.gilt, mouldingGeometry(w, h));

  // Pearls along the sight edge.
  const pearl = new THREE.IcosahedronGeometry(0.0078, 1);
  const run = (n: number, fn: (t: number) => [number, number]) => {
    for (let i = 0; i < n; i++) batch.add(m.leaf, pearl.clone(), place(...fn(i / (n - 1)), 0.061));
  };
  const e = 0.014;
  run(74, (t) => [-w / 2 - e + t * (w + e * 2), h / 2 + e]);
  run(74, (t) => [-w / 2 - e + t * (w + e * 2), -h / 2 - e]);
  run(92, (t) => [-w / 2 - e, -h / 2 - e + t * (h + e * 2)]);
  run(92, (t) => [w / 2 + e, -h / 2 - e + t * (h + e * 2)]);

  // Carving: a palmette and curling leaves at each corner, a cartouche on each side.
  const drop = (() => {
    // One leaf lobe: broad shoulder, pointed tip, hollowed along the middle.
    const s = new THREE.Shape();
    s.moveTo(0, -0.1);
    s.bezierCurveTo(0.26, -0.06, 0.34, 0.42, 0.2, 0.7);
    s.quadraticCurveTo(0.1, 0.92, 0, 1);
    s.quadraticCurveTo(-0.1, 0.92, -0.2, 0.7);
    s.bezierCurveTo(-0.34, 0.42, -0.26, -0.06, 0, -0.1);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.16, bevelSize: 0.1, bevelOffset: -0.1, bevelSegments: 4, curveSegments: 7 });
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      // Hollow the face and lift the tip, as a chisel would leave it.
      const groove = 0.09 * Math.exp(-((x / 0.055) ** 2)) * (1 - y * 0.6);
      pos.setZ(i, pos.getZ(i) * (1 - 0.35 * y) + (pos.getZ(i) > 0.05 ? -groove : 0) + 0.12 * y * y);
    }
    g.deleteAttribute("uv");
    g.deleteAttribute("normal");
    return toCreasedNormals(mergeVertices(g, 1e-4), 0.9);
  })();
  const lobe = (cx: number, cy: number, z: number, angle: number, length: number, girth: number) =>
    batch.add(m.leaf, drop.clone(), place(cx, cy, z, 0, 0, angle - Math.PI / 2, length * girth, length, length * 0.62));
  const palmette = (cx: number, cy: number, facing: number, spread: number, n: number, size: number) => {
    for (let i = 0; i < n; i++) {
      const t = i / (n - 1) - 0.5;
      lobe(cx, cy, 0.138 + (0.5 - Math.abs(t)) * 0.02, facing + t * spread, size * (1 - Math.abs(t) * 0.62), 0.92);
    }
    lobe(cx, cy, 0.166, facing, size * 0.62, 0.8);
    batch.add(m.leaf, new THREE.SphereGeometry(1, 16, 10), place(cx, cy, 0.168, 0, 0, 0, size * 0.2, size * 0.2, 0.03));
  };
  const scroll = (cx: number, cy: number, a: number, flip: number, size: number) => {
    const points: THREE.Vector3[] = [];
    for (let i = 0; i <= 26; i++) {
      const t = i / 26;
      const r = size * (1 - t * 0.84);
      const q = a + flip * t * Math.PI * 3.2;
      points.push(new THREE.Vector3(cx + Math.cos(q) * r, cy + Math.sin(q) * r, 0.152 + t * 0.022));
    }
    batch.add(m.leaf, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 44, size * 0.19, 8));
    batch.add(m.leaf, new THREE.SphereGeometry(size * 0.24, 12, 8), place(cx, cy, 0.176));
  };
  const o = FRAME_WIDTH * 0.55;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const cx = sx * (w / 2 + o);
      const cy = sy * (h / 2 + o);
      const out = Math.atan2(sy, sx);
      palmette(cx, cy, out, 2.2, 5, 0.17);
      // Leaves trailing along both rails.
      lobe(cx - sx * 0.05, cy + sy * 0.03, 0.15, sx > 0 ? Math.PI - sy * 0.16 : sy * 0.16, 0.26, 0.55);
      lobe(cx + sx * 0.03, cy - sy * 0.05, 0.15, (sy > 0 ? -1 : 1) * (Math.PI / 2 + sx * -sy * -0.16), 0.26, 0.55);
      scroll(cx - sx * 0.12, cy + sy * 0.066, sy > 0 ? Math.PI / 2 : -Math.PI / 2, sx * sy, 0.046);
      scroll(cx + sx * 0.066, cy - sy * 0.12, sx > 0 ? 0 : Math.PI, -sx * sy, 0.046);
    }
  }
  const cartouche = (cx: number, cy: number, facing: number, size: number) => {
    const nx = Math.cos(facing);
    const ny = Math.sin(facing);
    const tx = -ny;
    const ty = nx;
    palmette(cx, cy, facing, 2.5, 7, size);
    for (const s of [-1, 1]) {
      lobe(cx + tx * s * size * 0.25, cy + ty * s * size * 0.25, 0.146, Math.atan2(ty * s + ny * 0.18, tx * s + nx * 0.18), size * 1.5, 0.42);
      scroll(cx + tx * s * size * 0.92 + nx * 0.03, cy + ty * s * size * 0.92 + ny * 0.03, facing, s, size * 0.3);
    }
  };
  cartouche(0, h / 2 + o + 0.01, Math.PI / 2, 0.2);
  cartouche(0, -h / 2 - o, -Math.PI / 2, 0.14);
  cartouche(w / 2 + o, 0, 0, 0.13);
  cartouche(-w / 2 - o, 0, Math.PI, 0.13);
  drop.dispose();
  pearl.dispose();
  batch.build(group, { cast: false });
  return group;
}

const MEMORY_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uMap, uDepth;
uniform float uReveal, uWhisper, uTime, uAspect;
uniform vec2 uParallax, uFocus;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 11.7; a *= 0.5; }
  return s;
}
float lum(vec3 c) { return dot(c, vec3(0.25, 0.62, 0.13)); }

void main() {
  vec2 frame = vec2(uAspect, 1.0);
  float depth = texture2D(uDepth, vUv).r;
  vec2 uv = (vUv - 0.5) * 0.968 + 0.5 + uParallax * (depth - 0.4);

  // The picture returns outwards from the child's hand on the queen, stroke by stroke.
  float dist = length((vUv - uFocus) * frame);
  float swirl = fbm(vUv * 2.6) * 5.0;
  vec2 dir = vec2(cos(swirl), sin(swirl));
  float strokes = vnoise(vec2(dot(vUv, dir) * 7.0, dot(vUv, vec2(-dir.y, dir.x)) * 62.0));
  float field = dist + (fbm(vUv * 6.0) - 0.47) * 0.44 + (strokes - 0.5) * 0.17;
  float front = mix(-0.32, 1.2, uReveal);
  float body = smoothstep(front, front - 0.09, field);
  float edge = exp(-pow((field - front + 0.03) / 0.04, 2.0)) * smoothstep(0.0, 0.04, uReveal) * smoothstep(1.0, 0.85, uReveal);
  float warmth = smoothstep(0.03, 0.5, front - field);

  vec3 paint = texture2D(uMap, uv).rgb;
  float l = lum(paint);
  vec3 moonlit = vec3(0.46, 0.66, 1.0) * pow(l, 0.85) * 0.8;
  vec3 color = mix(moonlit, paint, warmth);

  // Sunlight in the picture is not quite still.
  float sun = smoothstep(0.22, 0.7, l);
  color *= 1.42 + sun * (0.2 + 0.07 * sin(uTime * 0.63) + 0.05 * sin(uTime * 1.07 + vUv.y * 4.0));

  // Dust turning in the painted sunbeams.
  vec2 mp = vUv * frame * 26.0 + vec2(uTime * 0.05, -uTime * 0.08 + sin(uTime * 0.2 + vUv.x * 9.0) * 0.12);
  vec2 cell = floor(mp);
  float who = hash12(cell);
  float mote = smoothstep(0.075, 0.0, length(fract(mp) - 0.2 - 0.6 * vec2(hash12(cell + 3.1), hash12(cell + 8.7))));
  float beam = smoothstep(0.75, 0.2, vUv.x) * smoothstep(0.2, 0.55, vUv.y);
  color += vec3(1.0, 0.76, 0.42) * mote * step(0.62, who) * beam * (0.35 + 0.35 * sin(uTime * (0.6 + who) + who * 30.0)) * warmth;

  // Ridges of paint catch a little raking light.
  vec2 e = vec2(0.0011, 0.0009);
  float gx = lum(texture2D(uMap, uv + vec2(e.x, 0.0)).rgb) - lum(texture2D(uMap, uv - vec2(e.x, 0.0)).rgb);
  float gy = lum(texture2D(uMap, uv + vec2(0.0, e.y)).rgb) - lum(texture2D(uMap, uv - vec2(0.0, e.y)).rgb);
  color *= 1.0 + clamp((gy - gx) * 0.9, -0.12, 0.16);

  vec3 rim = mix(vec3(0.55, 0.78, 1.0), vec3(1.0, 0.7, 0.34), smoothstep(0.1, 0.65, uReveal)) * edge * 2.1;

  // Before the move: nothing but the wall, and a breath of the picture as the queen comes near.
  vec2 near = min(vUv, 1.0 - vUv) * frame * 2.364;
  float shade = 0.62 * exp(-min(near.x, near.y) * 9.0) + 0.24 * smoothstep(0.35, 1.0, vUv.y) + 0.1;
  float ghost = uWhisper * smoothstep(0.62, 0.05, dist + (fbm(vUv * 5.0 + uTime * 0.12) - 0.5) * 0.6) * (1.0 - body);

  float alpha = clamp(body + ghost * 0.5, 0.0, 1.0);
  alpha = alpha + shade * (1.0 - alpha);
  vec3 outColor = color * body + moonlit * 1.5 * ghost + rim * (0.35 + 0.65 * strokes);
  float inset = smoothstep(0.0, 0.03, min(near.x, near.y));
  outColor *= mix(0.5, 1.0, inset);
  gl_FragColor = vec4(outColor, alpha);
}
`;

const STREAM_VERTEX = /* glsl */ `
attribute vec4 aSeed;
uniform vec3 uFrom, uTo;
uniform vec2 uSize;
uniform float uFlow, uTime, uPixels;
varying float vAlpha;
varying float vWarm;
void main() {
  float p = clamp((uFlow - aSeed.z * 0.55) / 0.45, 0.0, 1.0);
  float e = p * p * (3.0 - 2.0 * p);
  vec3 end = uTo + vec3((aSeed.x - 0.5) * uSize.x, (aSeed.y - 0.5) * uSize.y, 0.05);
  vec3 start = uFrom + vec3((aSeed.y - 0.5) * 0.09, 0.0, (aSeed.x - 0.5) * 0.09);
  vec3 c1 = start + vec3((aSeed.x - 0.5) * 0.9, 1.0 + aSeed.w * 0.7, 0.3 * (aSeed.y - 0.5));
  vec3 c2 = end + vec3((aSeed.y - 0.5) * 0.6, 0.2 + aSeed.w * 0.5, 1.5 + aSeed.x);
  float q = 1.0 - e;
  vec3 pos = q * q * q * start + 3.0 * q * q * e * c1 + 3.0 * q * e * e * c2 + e * e * e * end;
  float life = sin(3.14159 * p);
  float t = uTime * 1.4 + aSeed.w * 40.0;
  pos += vec3(sin(t), cos(t * 0.8), sin(t * 1.2 + 1.0)) * 0.055 * life;
  vec4 mv = viewMatrix * vec4(pos, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(uPixels * (0.007 + 0.011 * aSeed.w) / -mv.z, 1.2, 22.0);
  vAlpha = pow(life, 0.7) * step(0.0001, p) * step(p, 0.9999);
  vWarm = smoothstep(0.35, 0.95, p);
}
`;

const STREAM_FRAGMENT = /* glsl */ `
varying float vAlpha;
varying float vWarm;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-r * r * 5.0) * vAlpha;
  gl_FragColor = vec4(mix(vec3(0.62, 0.82, 1.0), vec3(1.0, 0.68, 0.32), vWarm) * a * 2.6, 1.0);
}
`;

export interface Memory {
  group: THREE.Group;
  picture: THREE.ShaderMaterial;
  stream: THREE.ShaderMaterial;
}

export function buildMemory(m: Materials, shared: Shared, map: THREE.Texture, depth: THREE.Texture, from: THREE.Vector3): Memory {
  const group = new THREE.Group();
  const frame = buildFrame(m);
  frame.position.set(0, PICTURE.y, PICTURE.z);
  group.add(frame);

  const picture = new THREE.ShaderMaterial({
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: MEMORY_FRAGMENT,
    uniforms: {
      uMap: { value: map },
      uDepth: { value: depth },
      uReveal: { value: 0 },
      uWhisper: { value: 0 },
      uTime: shared.time,
      uAspect: { value: PICTURE.width / PICTURE.height },
      uParallax: { value: new THREE.Vector2() },
      uFocus: { value: new THREE.Vector2(0.505, 0.41) },
    },
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
  });
  const canvas = new THREE.Mesh(new THREE.PlaneGeometry(PICTURE.width + 0.01, PICTURE.height + 0.01), picture);
  canvas.position.set(0, PICTURE.y, PICTURE.z + 0.026);
  canvas.renderOrder = 2;
  group.add(canvas);

  const COUNT = 340;
  const rand = seeded(1901);
  const seeds = new Float32Array(COUNT * 4).map(() => rand());
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
  geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 4));
  const stream = new THREE.ShaderMaterial({
    vertexShader: STREAM_VERTEX,
    fragmentShader: STREAM_FRAGMENT,
    uniforms: {
      uFrom: { value: from.clone() },
      uTo: { value: new THREE.Vector3(0, PICTURE.y, PICTURE.z) },
      uSize: { value: new THREE.Vector2(PICTURE.width * 0.86, PICTURE.height * 0.86) },
      uFlow: { value: 0 },
      uTime: shared.time,
      uPixels: { value: 900 },
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geometry, stream);
  points.frustumCulled = false;
  points.renderOrder = 6;
  group.add(points);

  return { group, picture, stream };
}
