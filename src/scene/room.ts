import * as THREE from "three";
import { NICHE, ROOM, WINDOW, type Shared } from "./config";
import type { Materials } from "./materials";
import { GeoBatch, archBand, archPath, carve, grainUV, lathe, lerp, place, scaleUV, timber } from "./util";

const TILE = 1 / 2.4;
const PIERS = [-4.3, -1.7, 0.9, 3.5];

const VALUE_NOISE = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
`;

/* ----------------------------------- vault ----------------------------------- */

interface VaultPoint {
  x: number;
  y: number;
  nx: number;
  ny: number;
  s: number;
}

/** A shallow pointed barrel vault: one arc from each wall, meeting at a ridge. */
function vaultProfile(n: number): VaultPoint[] {
  const a = new THREE.Vector2(ROOM.halfW, ROOM.spring);
  const b = new THREE.Vector2(0, ROOM.apex);
  const chord = a.distanceTo(b);
  const sag = 0.6;
  const r = ((chord * chord) / 4 + sag * sag) / (2 * sag);
  const dir = b.clone().sub(a).normalize();
  const c = a.clone().add(b).multiplyScalar(0.5).add(new THREE.Vector2(-dir.y, dir.x).multiplyScalar(r - sag));
  const from = Math.atan2(a.y - c.y, a.x - c.x);
  const to = Math.atan2(b.y - c.y, b.x - c.x);
  const right: VaultPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const t = lerp(from, to, i / n);
    right.push({
      x: c.x + r * Math.cos(t),
      y: c.y + r * Math.sin(t),
      nx: -Math.cos(t),
      ny: -Math.sin(t),
      s: r * (t - from),
    });
  }
  const total = right[n].s;
  const left = right
    .slice()
    .reverse()
    .map((p) => ({ x: -p.x, y: p.y, nx: -p.nx, ny: p.ny, s: 2 * total - p.s }));
  return [...right, ...left];
}

function vaultSurface(profile: VaultPoint[], z0: number, z1: number): THREE.BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  profile.forEach((p, i) => {
    for (const z of [z0, z1]) {
      position.push(p.x, p.y, z);
      normal.push(p.nx, p.ny, 0);
      uv.push(z * TILE, p.s * TILE);
    }
    if (i > 0) {
      const k = i * 2;
      index.push(k - 2, k - 1, k, k, k - 1, k + 1);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  return g;
}

function ribGeometry(profile: VaultPoint[], thickness: number, depth: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  profile.forEach((p, i) => {
    if (i === 0) shape.moveTo(p.x, p.y);
    else shape.lineTo(p.x, p.y);
  });
  for (let i = profile.length - 1; i >= 0; i--) {
    const p = profile[i];
    const onRight = i < profile.length / 2;
    const x = p.x + p.nx * thickness;
    shape.lineTo(onRight ? Math.max(0, x) : Math.min(0, x), p.y + p.ny * thickness);
  }
  return carve(shape, depth, 0.035);
}

/* ---------------------------------- windows ---------------------------------- */

function quatrefoil(cx: number, cy: number, r: number, o: number): THREE.Path {
  const path = new THREE.Path();
  const t = (o + Math.sqrt(2 * r * r - o * o)) / 2;
  const half = Math.atan2(t, t - o);
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    path.absarc(cx + Math.cos(a) * o, cy + Math.sin(a) * o, r, a - half, a + half, false);
  }
  return path;
}

function traceryShape(centre: number): THREE.Shape {
  const s = archPath(new THREE.Shape(), WINDOW.width + 0.04, WINDOW.sill - 0.02, WINDOW.spring, centre);
  for (const side of [-1, 1]) {
    s.holes.push(archPath(new THREE.Path(), 0.67, WINDOW.sill + 0.05, WINDOW.spring - 0.04, centre + side * 0.385));
  }
  s.holes.push(quatrefoil(centre, WINDOW.spring + 0.74, 0.165, 0.15));
  return s;
}

const GLASS_FRAGMENT = /* glsl */ `
varying vec3 vWorld;
uniform float uCookie;
${VALUE_NOISE}
void main() {
  vec2 p = vec2(vWorld.z, vWorld.y);
  const vec2 PANE = vec2(0.155, 0.225);
  vec2 q = p / PANE;
  float a = q.x + q.y, b = q.x - q.y;
  float g = length(1.0 / PANE);
  float d = min(abs(fract(a + 0.5) - 0.5), abs(fract(b + 0.5) - 0.5)) / g;
  float fw = max(fwidth(p.x), fwidth(p.y)) * 0.8;
  float lead = 1.0 - smoothstep(0.0052 - fw, 0.0052 + fw, d);
  float bar = 1.0 - smoothstep(0.009 - fw, 0.009 + fw, min(abs(p.y - 1.92), abs(p.y - 2.58)));
  float dark = max(lead, bar);
  vec2 id = floor(vec2(a, b));
  float r = hash12(id + 7.0);
  float wave = fbm(p * 9.0 + r * 5.0);

  // Heraldic glass in the quatrefoil: ruby and gold, with a little blue.
  float head = smoothstep(3.62, 3.63, p.y);
  float pick = hash12(id + 3.0);
  vec3 stain = pick < 0.4 ? vec3(0.95, 0.10, 0.08) : pick < 0.62 ? vec3(0.12, 0.34, 0.75) : vec3(1.0, 0.62, 0.2);

  if (uCookie > 0.5) {
    vec3 through = mix(vec3(0.86, 0.95, 1.0) * (0.74 + 0.36 * r), stain * 0.62, head);
    gl_FragColor = vec4(through * (1.0 - dark), 1.0);
    return;
  }
  vec3 pane = vec3(0.05, 0.095, 0.19) * (0.35 + 0.9 * r) * (0.55 + 0.9 * wave);
  float alpha = 0.3 + 0.24 * r;
  pane = mix(pane, stain * 0.42 * (0.5 + 0.7 * wave), head);
  alpha = mix(alpha, 0.94, head);
  gl_FragColor = vec4(mix(pane, vec3(0.004, 0.005, 0.008), dark), mix(alpha, 1.0, dark));
}
`;

/* ------------------------------------ sky ------------------------------------ */

const SKY_FRAGMENT = /* glsl */ `
varying vec3 vDir;
uniform vec3 uMoon;
uniform float uTime;
${VALUE_NOISE}
float ridge(float az, float seed, float f) { return fbm(vec2(az * f + seed, seed)); }
void main() {
  vec3 d = normalize(vDir);
  float az = atan(d.z, -d.x);
  float el = asin(clamp(d.y, -1.0, 1.0));
  vec3 col = mix(vec3(0.034, 0.066, 0.142), vec3(0.006, 0.013, 0.04), smoothstep(-0.05, 0.5, el));

  vec3 side = normalize(cross(vec3(0.0, 1.0, 0.0), uMoon));
  vec3 up = cross(uMoon, side);
  vec2 m = vec2(dot(d, side), dot(d, up));
  float r = length(m);
  float front = step(0.0, dot(d, uMoon));
  const float R = 0.027;
  float disc = smoothstep(R, R * 0.965, r) * front;
  float maria = fbm(m / R * 1.7 + 4.0);
  vec3 moon = vec3(1.0, 0.97, 0.88) * mix(1.0, 0.56, smoothstep(0.42, 0.68, maria)) * (0.82 + 0.3 * sqrt(max(0.0, 1.0 - r * r / (R * R))));

  vec2 sp = vec2(az, el) * 85.0;
  vec2 cell = floor(sp);
  float star = hash12(cell);
  vec2 jitter = vec2(hash12(cell + 9.0), hash12(cell + 4.0)) * 0.6 + 0.2;
  float twinkle = 0.65 + 0.35 * sin(uTime * (1.0 + star * 2.0) + star * 60.0);
  float stars = step(0.93, star) * smoothstep(0.11, 0.0, length(fract(sp) - jitter)) * twinkle * smoothstep(0.02, 0.3, el);

  vec2 cp = vec2(az * 2.6 - uTime * 0.006, el * 8.0);
  float cloud = smoothstep(0.42, 0.78, fbm(cp + fbm(cp * 1.7) * 0.8));
  float glow = exp(-r * 13.0) * 0.42 + exp(-r * 3.6) * 0.1;

  col += stars * 0.8 * (1.0 - cloud);
  col = mix(col, moon * 3.4, disc * (1.0 - cloud * 0.55));
  col += vec3(0.62, 0.78, 1.0) * glow * front * (0.55 + 0.75 * cloud);
  col = mix(col, vec3(0.075, 0.11, 0.18) + vec3(0.5, 0.62, 0.8) * glow, cloud * 0.4);

  // Three ridges under mist, and the far tower that also stands in the painting.
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float top = 0.05 - k * 0.03 + (ridge(az, 3.0 + k * 7.0, 2.3 + k * 1.6) - 0.5) * (0.13 - k * 0.03);
    if (i == 1) {
      float t = abs(az - 0.745);
      top = max(top, t < 0.011 ? 0.082 : t < 0.0145 ? 0.077 : 0.0);
      top = max(top, 0.122 - t * 8.0 - step(0.009, t));
      top = max(top, abs(az - 0.782) < 0.017 ? 0.055 : 0.0);
    }
    float mask = smoothstep(top + 0.0016, top - 0.0016, el);
    float mist = smoothstep(top - 0.1, top, el);
    vec3 land = mix(vec3(0.052, 0.082, 0.145), vec3(0.008, 0.013, 0.026), k / 2.0 * 0.6 + mist * 0.4);
    col = mix(col, land, mask);
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

const WORLD_VERTEX = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

/* ----------------------------------- build ------------------------------------ */

export interface Room {
  group: THREE.Group;
  /** Everything that shapes the moonlight on its way in. */
  aperture: { glass: THREE.Mesh[]; occluders: THREE.Mesh[] };
  glassMaterial: THREE.ShaderMaterial;
  skyMaterial: THREE.ShaderMaterial;
}

export function buildRoom(m: Materials, shared: Shared, moonInSky: THREE.Vector3): Room {
  const group = new THREE.Group();
  const masonry = new GeoBatch();
  const depth = ROOM.front - ROOM.back;
  const midZ = (ROOM.front + ROOM.back) / 2;
  const width = ROOM.halfW * 2;

  // Floor, laid on the diagonal.
  const floor = new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2).translate(0, 0, midZ);
  {
    const pos = floor.attributes.position;
    const uv = floor.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      uv.setXY(i, ((x + z) * Math.SQRT1_2) / 2.9, ((x - z) * Math.SQRT1_2) / 2.9);
    }
  }
  masonry.add(m.floor, floor);

  // Back wall with the arched niche that holds the frame.
  const back = new THREE.Shape();
  back.moveTo(-ROOM.halfW, 0);
  back.lineTo(ROOM.halfW, 0);
  back.lineTo(ROOM.halfW, 8.1);
  back.lineTo(-ROOM.halfW, 8.1);
  back.closePath();
  back.holes.push(archPath(new THREE.Path(), NICHE.width, NICHE.sill, NICHE.spring));
  masonry.add(
    m.stone,
    scaleUV(
      new THREE.ExtrudeGeometry(back, { depth: ROOM.back - NICHE.back, bevelEnabled: false, curveSegments: 24 }),
      TILE,
    ),
    place(0, 0, NICHE.back),
  );
  masonry.add(m.stone, scaleUV(new THREE.PlaneGeometry(3.1, 5.6), 2.1), place(0, NICHE.sill + 2.7, NICHE.back + 0.002));
  masonry.add(m.trim, carve(archBand(NICHE.width, 0.17, NICHE.sill, NICHE.spring), 0.13, 0.03, 24), place(0, 0, ROOM.back + 0.04));
  masonry.add(m.trim, carve(archBand(NICHE.width + 0.34, 0.06, NICHE.sill, NICHE.spring), 0.19, 0.025, 24), place(0, 0, ROOM.back + 0.05));
  masonry.add(m.trim, new THREE.BoxGeometry(NICHE.width + 0.5, 0.1, 0.62), place(0, NICHE.sill - 0.045, ROOM.back + 0.03));
  masonry.add(m.trim, new THREE.BoxGeometry(NICHE.width + 0.36, 0.06, 0.5), place(0, NICHE.sill - 0.125, ROOM.back + 0.02));

  // Right wall, and the front wall with its doorway.
  masonry.add(m.stone, scaleUV(new THREE.PlaneGeometry(depth, 5.2), 1), place(ROOM.halfW, 2.6, midZ, 0, -Math.PI / 2, 0));
  const front = new THREE.Shape();
  front.moveTo(-ROOM.halfW, 0);
  front.lineTo(-0.95, 0);
  front.lineTo(-0.95, 2.15);
  front.absarc(0.95, 2.15, 1.9, Math.PI, Math.PI * (2 / 3), true);
  front.absarc(-0.95, 2.15, 1.9, Math.PI / 3, 0, true);
  front.lineTo(0.95, 0);
  front.lineTo(ROOM.halfW, 0);
  front.lineTo(ROOM.halfW, 8.1);
  front.lineTo(-ROOM.halfW, 8.1);
  front.closePath();
  masonry.add(
    m.stone,
    scaleUV(new THREE.ExtrudeGeometry(front, { depth: 0.4, bevelEnabled: false, curveSegments: 20 }), TILE),
    place(0, 0, ROOM.front + 0.4, 0, Math.PI, 0),
  );
  masonry.add(m.trim, carve(archBand(1.9, 0.18, 0, 2.15), 0.16, 0.035, 20), place(0, 0, ROOM.front - 0.03));

  // Vault, ribs and the shafts that carry them.
  const profile = vaultProfile(16);
  masonry.add(m.stone, vaultSurface(profile, ROOM.back, ROOM.front));
  const shaft = lathe(
    (p) => {
      p.moveTo(0.235, 0);
      p.lineTo(0.235, 0.12);
      p.quadraticCurveTo(0.24, 0.17, 0.19, 0.18);
      p.quadraticCurveTo(0.21, 0.25, 0.15, 0.27);
      p.lineTo(0.135, 0.3);
      p.lineTo(0.135, 4.32);
      p.lineTo(0.165, 4.34);
      p.quadraticCurveTo(0.175, 4.365, 0.15, 4.39);
      p.quadraticCurveTo(0.16, 4.54, 0.235, 4.62);
      p.lineTo(0.255, 4.64);
      p.lineTo(0.255, 4.76);
    },
    20,
    5,
  );
  for (const z of [...PIERS, ROOM.front - 0.12]) {
    masonry.add(m.trim, ribGeometry(profile, 0.24, 0.24), place(0, 0, z));
    for (const side of [-1, 1]) {
      masonry.add(m.trim, shaft.clone(), place(side * (ROOM.halfW - 0.03), 0, z));
      for (const o of [-0.16, 0.16]) {
        masonry.add(
          m.trim,
          new THREE.CylinderGeometry(0.05, 0.05, 4.4, 10, 1, true),
          place(side * (ROOM.halfW - 0.05), 2.2, z + o),
        );
      }
    }
  }
  masonry.add(m.trim, ribGeometry(profile, 0.2, 0.18), place(0, 0, ROOM.back + 0.07));
  masonry.add(m.trim, new THREE.CylinderGeometry(0.09, 0.09, depth, 10, 1, true), place(0, ROOM.apex - 0.02, midZ, Math.PI / 2));
  masonry.build(group, { cast: false });

  // The left wall, pierced by three lancets. It never casts: the moonlight is
  // printed through its openings instead, which keeps the edges soft.
  const pierced = new THREE.Shape();
  pierced.moveTo(ROOM.back - 0.4, 0);
  pierced.lineTo(ROOM.front + 0.4, 0);
  pierced.lineTo(ROOM.front + 0.4, 5.2);
  pierced.lineTo(ROOM.back - 0.4, 5.2);
  pierced.closePath();
  for (const z of WINDOW.centres) {
    pierced.holes.push(archPath(new THREE.Path(), WINDOW.width, WINDOW.sill, WINDOW.spring, z));
  }
  const pane = new THREE.ExtrudeGeometry(pierced, { depth: 0.55, bevelEnabled: false, curveSegments: 20 });
  scaleUV(pane, TILE).rotateY(-Math.PI / 2).translate(-ROOM.halfW, 0, 0);
  const wall = new THREE.Mesh(pane, m.stone);
  wall.receiveShadow = true;
  group.add(wall);

  const traceryGeometry = new GeoBatch(place(WINDOW.plane, 0, 0, 0, -Math.PI / 2, 0));
  for (const z of WINDOW.centres) traceryGeometry.add(m.trim, carve(traceryShape(z), 0.13, 0.022, 12));
  const tracery = traceryGeometry.build(group, { cast: false })[0];

  const glassMaterial = new THREE.ShaderMaterial({
    vertexShader: WORLD_VERTEX,
    fragmentShader: GLASS_FRAGMENT,
    uniforms: { uCookie: { value: 0 } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const glass = WINDOW.centres.map((z) => {
    const g = new THREE.ShapeGeometry(archPath(new THREE.Shape(), WINDOW.width, WINDOW.sill, WINDOW.spring, z), 20);
    const mesh = new THREE.Mesh(g.rotateY(-Math.PI / 2).translate(WINDOW.plane - 0.01, 0, 0), glassMaterial);
    mesh.renderOrder = 1;
    group.add(mesh);
    return mesh;
  });

  // Door: planks, iron straps, studs and a ring.
  const door = new GeoBatch(place(0, 0, ROOM.front + 0.16, 0, Math.PI, 0));
  const leaf = archPath(new THREE.Shape(), 1.9, 0, 2.15);
  door.add(m.walnut, grainUV(carve(leaf, 0.09, 0.006, 16), 1.2), place(0, 0, 0));
  for (let i = -3; i <= 3; i++) {
    const x = i * 0.27;
    const h = 2.15 + Math.sqrt(1.9 * 1.9 - (Math.abs(x) + 0.95) ** 2) - 0.03;
    door.add(m.walnutDark, new THREE.BoxGeometry(0.012, h, 0.012), place(x, h / 2, 0.046));
  }
  for (const y of [0.45, 1.35, 2.2]) {
    door.add(m.iron, new THREE.BoxGeometry(1.66, 0.085, 0.022), place(-0.08, y, 0.056));
    door.add(m.iron, new THREE.CylinderGeometry(0.085, 0.085, 0.022, 20), place(0.75, y, 0.056, Math.PI / 2));
    for (let i = 0; i < 7; i++) door.add(m.iron, new THREE.SphereGeometry(0.02, 10, 6), place(-0.8 + i * 0.25, y, 0.068));
  }
  door.add(m.iron, new THREE.TorusGeometry(0.085, 0.012, 8, 28), place(0.66, 1.08, 0.075));
  door.add(m.iron, new THREE.CylinderGeometry(0.035, 0.045, 0.03, 16), place(0.66, 1.165, 0.06, Math.PI / 2));
  door.build(group, { cast: false });

  const rug = new THREE.Mesh(new THREE.BoxGeometry(3.95, 0.014, 4.94), m.rug);
  rug.position.set(0, 0.007, 0.05);
  rug.receiveShadow = true;
  group.add(rug);

  // Timber sill along the windows, over the low cases.
  const sill = new GeoBatch();
  for (const z of WINDOW.centres) sill.add(m.walnut, timber(0.44, 0.045, 2.24), place(-ROOM.halfW + 0.2, 1.17, z));
  sill.build(group, { cast: false });

  const skyMaterial = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 clip = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
        gl_Position = clip.xyww;
        gl_Position.z *= 0.99999;
      }
    `,
    fragmentShader: SKY_FRAGMENT,
    uniforms: { uMoon: { value: moonInSky.clone().normalize() }, uTime: shared.time },
    side: THREE.BackSide,
    depthWrite: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(50, 48, 24), skyMaterial);
  sky.frustumCulled = false;
  sky.renderOrder = 0.5;
  group.add(sky);

  return { group, aperture: { glass, occluders: [wall, tracery] }, glassMaterial, skyMaterial };
}

/**
 * Prints the light that gets through the windows, as seen from the moon, into a
 * texture. The moon's spotlight uses it as a cookie and the light shafts use it
 * as their cross-section, so both agree on every mullion and lead line.
 */
export function printMoonCookie(
  renderer: THREE.WebGLRenderer,
  room: Room,
  moon: THREE.SpotLight,
  size: number,
): THREE.WebGLRenderTarget {
  const options: THREE.RenderTargetOptions = {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
  };
  const a = new THREE.WebGLRenderTarget(size, size, options);
  const b = new THREE.WebGLRenderTarget(size, size, { ...options, generateMipmaps: false, minFilter: THREE.LinearFilter });

  moon.updateMatrixWorld();
  moon.target.updateMatrixWorld();
  moon.shadow.updateMatrices(moon);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  const black = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide });
  const lit = room.glassMaterial.clone();
  lit.uniforms.uCookie.value = 1;
  lit.transparent = false;
  lit.depthWrite = true;
  room.group.updateMatrixWorld(true);
  const stand = (source: THREE.Mesh, material: THREE.Material) => {
    const mesh = new THREE.Mesh(source.geometry, material);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(source.matrixWorld);
    mesh.frustumCulled = false;
    scene.add(mesh);
  };
  room.aperture.occluders.forEach((o) => stand(o, black));
  room.aperture.glass.forEach((g) => stand(g, lit));
  renderer.setRenderTarget(b);
  renderer.render(scene, moon.shadow.camera);

  // Soften once in each direction: moonlight has a real penumbra by the time it lands.
  const blur = new THREE.ShaderMaterial({
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tMap;
      uniform vec2 uStep;
      void main() {
        vec3 c = vec3(0.0);
        float w = 0.0;
        for (int i = -5; i <= 5; i++) {
          float k = exp(-float(i * i) / 9.0);
          c += texture2D(tMap, vUv + uStep * float(i)).rgb * k;
          w += k;
        }
        gl_FragColor = vec4(c / w, 1.0);
      }
    `,
    uniforms: { tMap: { value: b.texture }, uStep: { value: new THREE.Vector2(1.1 / size, 0) } },
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blur);
  const stage = new THREE.Scene().add(quad);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const c = b.clone();
  renderer.setRenderTarget(c);
  renderer.render(stage, camera);
  blur.uniforms.tMap.value = c.texture;
  blur.uniforms.uStep.value.set(0, 1.1 / size);
  renderer.setRenderTarget(a);
  renderer.render(stage, camera);
  renderer.setRenderTarget(null);

  b.dispose();
  c.dispose();
  black.dispose();
  lit.dispose();
  blur.dispose();
  quad.geometry.dispose();
  return a;
}
