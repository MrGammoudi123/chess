import * as THREE from "three";
import { MOONLIGHT, PICTURE, WINDOW, type Shared } from "./config";
import type { Wick } from "./furniture";
import { seeded } from "./util";

const DUST_VERTEX = /* glsl */ `
attribute vec4 aSeed;
uniform float uTime, uPixels, uMemory;
uniform mat4 uMoonMatrix;
uniform sampler2D uCookie;
uniform vec3 uPicture;
varying vec3 vColor;
void main() {
  float t = uTime * 0.32;
  vec3 p = position;
  p.x += sin(t * (0.5 + aSeed.x) + aSeed.y * 6.28) * 0.24;
  p.y += sin(t * (0.4 + aSeed.y) + aSeed.z * 6.28) * 0.18 + sin(t * 0.31 + aSeed.w * 9.0) * 0.1;
  p.z += cos(t * (0.6 + aSeed.z) + aSeed.x * 6.28) * 0.24;

  // A mote only shows where moonlight actually passes through the glass.
  vec4 q = uMoonMatrix * vec4(p, 1.0);
  vec2 uv = q.xy / q.w;
  vec3 moon = textureLod(uCookie, uv, 2.0).rgb;
  moon *= step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);

  vec3 r = p - uPicture;
  float z = max(r.z, 0.0);
  float cone = exp(-dot(r.xy, r.xy) / pow(0.75 + 0.5 * z, 2.0)) * exp(-z * 0.32);

  float twinkle = 0.55 + 0.45 * sin(uTime * (0.4 + aSeed.w) + aSeed.w * 40.0);
  vColor = (moon * vec3(0.62, 0.8, 1.0) * 1.5 + vec3(1.0, 0.68, 0.34) * cone * uMemory * 1.7) * twinkle;

  vec4 mv = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float size = uPixels * (0.0026 + 0.0042 * aSeed.w) / -mv.z;
  vColor *= smoothstep(0.25, 0.9, -mv.z) * min(1.0, size);
  gl_PointSize = clamp(size, 1.0, 13.0);
}
`;

const DUST_FRAGMENT = /* glsl */ `
varying vec3 vColor;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  gl_FragColor = vec4(vColor * smoothstep(1.0, 0.1, r) * 0.75, 1.0);
}
`;

export function buildDust(count: number, shared: Shared): THREE.Points {
  const rand = seeded(303);
  const position = new Float32Array(count * 3);
  const seed = new Float32Array(count * 4).map(() => rand());
  for (let i = 0; i < count; i++) {
    const p = new THREE.Vector3();
    if (rand() < 0.72) {
      // Start on a pane and travel down the beam.
      const z = WINDOW.centres[Math.floor(rand() * 3)] + (rand() - 0.5) * WINDOW.width;
      const y = WINDOW.sill + rand() * (WINDOW.spring + 1.1 - WINDOW.sill);
      p.set(WINDOW.plane, y, z).addScaledVector(MOONLIGHT, 0.5 + rand() * 9.5);
      if (p.y < 0.05) p.y = 0.05 + rand() * 2.4;
    } else {
      p.set((rand() - 0.5) * 6, 0.4 + rand() * 4, -4.5 + rand() * 6.5);
    }
    p.x = Math.min(4.4, p.x);
    p.z = Math.min(4.8, p.z);
    p.toArray(position, i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 4));
  const points = new THREE.Points(
    g,
    new THREE.ShaderMaterial({
      vertexShader: DUST_VERTEX,
      fragmentShader: DUST_FRAGMENT,
      uniforms: {
        uTime: shared.time,
        uMemory: shared.memory,
        uMoonMatrix: shared.moonMatrix,
        uCookie: shared.moonCookie,
        uPixels: { value: 900 },
        uPicture: { value: new THREE.Vector3(0, PICTURE.y, PICTURE.z) },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  points.frustumCulled = false;
  points.renderOrder = 5;
  return points;
}

const FLAME_VERTEX = /* glsl */ `
attribute vec3 aWick;
attribute vec3 aFlame; // size, seed, delay
uniform float uTime, uClock;
varying vec2 vP;
varying float vLit;
void main() {
  float size = aFlame.x, seed = aFlame.y * 40.0;
  float lit = aFlame.z < 0.0 ? 1.0 : smoothstep(aFlame.z, aFlame.z + 0.55, uClock);
  float flutter = sin(uTime * 9.0 + seed) * 0.5 + sin(uTime * 5.3 + seed * 1.7) * 0.5;
  vec3 toEye = normalize(cameraPosition - aWick);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toEye));
  float y = position.y;
  float scale = size * lit;
  vec3 p = aWick;
  p += right * position.x * 0.0215 * scale * (1.0 - 0.06 * flutter);
  p.y += y * 0.05 * scale * (1.0 + 0.09 * flutter);
  p += right * (sin(uTime * 2.3 + seed) * 0.0045 + flutter * 0.0015) * y * y * scale;
  vP = position.xy;
  vLit = lit * (0.92 + 0.08 * flutter);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const FLAME_FRAGMENT = /* glsl */ `
varying vec2 vP;
varying float vLit;
void main() {
  float y = vP.y;
  float w = 0.98 * pow(y + 0.015, 0.42) * pow(max(1.0 - y, 0.0), 0.78);
  float d = abs(vP.x) / max(w, 0.001);
  float body = smoothstep(1.0, 0.35, d);
  float core = smoothstep(1.0, 0.0, length(vec2(vP.x * 1.7, (y - 0.33) * 2.3)));
  vec3 c = mix(vec3(1.0, 0.24, 0.03), vec3(1.0, 0.62, 0.2), body);
  c = mix(c, vec3(1.0, 0.9, 0.66), core);
  c = mix(c, vec3(0.1, 0.2, 0.9), smoothstep(0.15, 0.0, y) * 0.75);
  gl_FragColor = vec4(c * body * vLit * 6.0, body * vLit * 0.75);
}
`;

const HALO_FRAGMENT = /* glsl */ `
varying vec2 vP;
varying float vLit;
void main() {
  float r = length(vP);
  float a = pow(max(0.0, 1.0 - r), 2.6);
  gl_FragColor = vec4(vec3(1.0, 0.5, 0.17) * a * vLit * 0.2, 1.0);
}
`;

const HALO_VERTEX = /* glsl */ `
attribute vec3 aWick;
attribute vec3 aFlame;
uniform float uTime, uClock;
varying vec2 vP;
varying float vLit;
void main() {
  float seed = aFlame.y * 40.0;
  float lit = aFlame.z < 0.0 ? 1.0 : smoothstep(aFlame.z, aFlame.z + 0.9, uClock);
  vec4 mv = viewMatrix * vec4(aWick + vec3(0.0, 0.02, 0.0), 1.0);
  mv.xy += position.xy * 0.4 * (0.7 + 0.3 * aFlame.x);
  vP = position.xy;
  vLit = lit * (0.9 + 0.1 * sin(uTime * 6.0 + seed) * sin(uTime * 2.7 + seed * 2.0));
  gl_Position = projectionMatrix * mv;
}
`;

/** All flames in one draw, and the soft air-glow around them in another. */
export function buildFlames(wicks: Wick[], shared: Shared, clock: { value: number }): THREE.Group {
  const group = new THREE.Group();
  const rand = seeded(55);
  const at = new Float32Array(wicks.length * 3);
  const flame = new Float32Array(wicks.length * 3);
  wicks.forEach((w, i) => {
    w.position.toArray(at, i * 3);
    flame.set([w.size, rand(), w.delay], i * 3);
  });
  const make = (corners: number[], vertex: string, fragment: string, blending: THREE.Blending, order: number) => {
    const g = new THREE.InstancedBufferGeometry();
    g.instanceCount = wicks.length;
    g.setAttribute("position", new THREE.Float32BufferAttribute(corners, 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute("aWick", new THREE.InstancedBufferAttribute(at, 3));
    g.setAttribute("aFlame", new THREE.InstancedBufferAttribute(flame, 3));
    const mesh = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader: vertex,
        fragmentShader: fragment,
        uniforms: { uTime: shared.time, uClock: clock },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending,
      }),
    );
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    group.add(mesh);
  };
  make([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], FLAME_VERTEX, FLAME_FRAGMENT, THREE.AdditiveBlending, 7);
  make([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], HALO_VERTEX, HALO_FRAGMENT, THREE.AdditiveBlending, 6);
  return group;
}

/** A blurred impression of the room for polished marble, brass, varnish and gold to reflect. */
export function bakeReflections(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const scene = new THREE.Scene();
  const trash: { dispose: () => void }[] = [];
  const glow = (g: THREE.BufferGeometry, r: number, gr: number, b: number, side: THREE.Side = THREE.DoubleSide) => {
    const material = new THREE.MeshBasicMaterial({ color: new THREE.Color().setRGB(r, gr, b), side });
    const mesh = new THREE.Mesh(g, material);
    trash.push(g, material);
    scene.add(mesh);
    return mesh;
  };
  const eye = 1.1;
  glow(new THREE.BoxGeometry(10, 7.4, 10.2), 0.016, 0.02, 0.034, THREE.BackSide).position.set(0, 3.7 - eye, 0.3);
  glow(new THREE.PlaneGeometry(9.8, 9.8), 0.03, 0.03, 0.036).rotation.x = Math.PI / 2;
  scene.children[1].position.set(0, 6 - eye, 0.3);
  for (const z of WINDOW.centres) {
    for (const s of [-0.385, 0.385]) {
      const w = glow(new THREE.PlaneGeometry(0.66, 2.35), 1.5, 2.1, 3.3);
      w.position.set(-4.95, 2.5 - eye, z + s);
      w.rotation.y = Math.PI / 2;
    }
    const patch = glow(new THREE.PlaneGeometry(3.6, 1.1), 0.12, 0.17, 0.26);
    patch.rotation.x = -Math.PI / 2;
    patch.position.set(0.8, 0.02 - eye, z + 3.1);
  }
  for (const [x, y, z, k] of [[2.15, 1.65, -3.55, 1.2], [-0.73, 1.1, -0.36, 0.45], [4.7, 2.4, 0.9, 1], [-4.7, 2.4, 0.9, 1], [1.22, 2.3, 5, 1], [-1.22, 2.3, 5, 1]]) {
    glow(new THREE.SphereGeometry(0.13 * k, 12, 8), 16, 7.5, 2.4).position.set(x, y - eye, z);
  }
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromScene(scene, 0.012, 0.05, 40);
  pmrem.dispose();
  trash.forEach((t) => t.dispose());
  return target;
}
