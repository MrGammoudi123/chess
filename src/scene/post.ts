import * as THREE from "three";
import { MOONLIGHT, PICTURE, WINDOW, type Quality, type Shared } from "./config";

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/**
 * Light shafts. Each pixel walks its view ray through the room and, at every
 * step, looks up whether moonlight reaches that point through the window glass.
 * The picture adds its own warm haze once the memory has returned.
 */
const SHAFT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tDepth, tCookie;
uniform mat4 uUnproject, uMoonMatrix;
uniform vec3 uEye, uMoonDir, uPicture;
uniform float uTime, uMoon, uMemory;

float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), f.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), f.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec4 far = uUnproject * vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec3 ray = far.xyz / far.w - uEye;
  float reach = length(ray);
  ray /= reach;
  // Stay inside the room: stop at the window wall.
  if (ray.x < -0.0001) reach = min(reach, (${WINDOW.plane.toFixed(3)} - uEye.x) / ray.x);
  reach = min(reach, 12.0);

  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float stride = reach / float(STEPS);
  vec3 moon = vec3(0.0);
  float warm = 0.0;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = uEye + ray * stride * (float(i) + jitter);
    vec4 q = uMoonMatrix * vec4(p, 1.0);
    vec2 uv = q.xy / q.w;
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      float along = p.x - (${WINDOW.plane.toFixed(3)});
      float haze = 0.45 + 0.9 * noise3(p * 1.5 + vec3(uTime * 0.05, -uTime * 0.03, uTime * 0.04));
      moon += textureLod(tCookie, uv, 2.6 + along * 0.16).rgb * haze * exp(-along * 0.09);
    }
    vec3 r = p - uPicture;
    float z = max(r.z, 0.0);
    warm += exp(-dot(r.xy, r.xy) / pow(0.72 + 0.42 * z, 2.0)) * exp(-z * 0.55);
  }
  // Haze scatters forwards, so shafts bloom when you look towards the windows.
  float mu = dot(ray, -uMoonDir);
  float g = 0.55;
  float phase = 0.4 + 0.6 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
  vec3 c = moon * stride * vec3(0.44, 0.62, 1.0) * phase * 0.034 * uMoon;
  c += warm * stride * vec3(1.0, 0.56, 0.22) * 0.03 * uMemory;
  gl_FragColor = vec4(c, 1.0);
}
`;

const SOFTEN = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform vec2 uTexel;
void main() {
  vec3 c = vec3(0.0);
  float w = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    float k = exp(-float(x * x + y * y) * 0.3);
    c += texture2D(tMap, vUv + vec2(float(x), float(y)) * uTexel).rgb * k;
    w += k;
  }
  gl_FragColor = vec4(c / w, 1.0);
}
`;

const DOWN = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap, tShaft;
uniform vec2 uTexel;
uniform float uFirst;
vec3 at(float x, float y) {
  vec2 uv = vUv + vec2(x, y) * uTexel;
  vec3 c = texture2D(tMap, uv).rgb;
  if (uFirst > 0.5) c = min(c + texture2D(tShaft, uv).rgb, vec3(14.0));
  return c;
}
float karis(vec3 c) { return 1.0 / (1.0 + max(c.r, max(c.g, c.b))); }
void main() {
  vec3 a = at(-1.0, 1.0), b = at(1.0, 1.0), c = at(-1.0, -1.0), d = at(1.0, -1.0), e = at(0.0, 0.0);
  vec3 f = at(-2.0, 0.0), g = at(2.0, 0.0), h = at(0.0, 2.0), i = at(0.0, -2.0);
  if (uFirst > 0.5) {
    float wa = karis(a), wb = karis(b), wc = karis(c), wd = karis(d), we = karis(e) * 2.0;
    gl_FragColor = vec4((a * wa + b * wb + c * wc + d * wd + e * we) / (wa + wb + wc + wd + we), 1.0);
    return;
  }
  gl_FragColor = vec4((a + b + c + d) * 0.17 + e * 0.12 + (f + g + h + i) * 0.05, 1.0);
}
`;

const UP = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap;
uniform vec2 uTexel;
uniform float uGain;
void main() {
  vec3 c = texture2D(tMap, vUv).rgb * 4.0;
  c += (texture2D(tMap, vUv + vec2(uTexel.x, 0.0)).rgb + texture2D(tMap, vUv - vec2(uTexel.x, 0.0)).rgb) * 2.0;
  c += (texture2D(tMap, vUv + vec2(0.0, uTexel.y)).rgb + texture2D(tMap, vUv - vec2(0.0, uTexel.y)).rgb) * 2.0;
  c += texture2D(tMap, vUv + uTexel).rgb + texture2D(tMap, vUv - uTexel).rgb;
  c += texture2D(tMap, vUv + vec2(uTexel.x, -uTexel.y)).rgb + texture2D(tMap, vUv + vec2(-uTexel.x, uTexel.y)).rgb;
  gl_FragColor = vec4(c / 16.0 * uGain, 1.0);
}
`;

const FINAL = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tMap, tShaft, tBloom;
uniform float uExposure, uBloom, uTime, uMemory, uFade, uAspect;

vec3 fit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 filmic(vec3 c) {
  const mat3 I = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 O = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  return clamp(O * fit(I * c), 0.0, 1.0);
}
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
void main() {
  vec3 c = texture2D(tMap, vUv).rgb + texture2D(tShaft, vUv).rgb;
  c = mix(c, texture2D(tBloom, vUv).rgb, uBloom);
  c *= uExposure;

  // Night adaptation: the darkest tones lose colour and lean blue; the memory undoes it.
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float night = smoothstep(0.09, 0.0, l) * (1.0 - 0.65 * uMemory);
  c = mix(c, l * vec3(0.72, 0.94, 1.42), night * 0.55);

  c = filmic(c / 0.6);
  c = pow(c, vec3(0.4545));
  // A little more depth in the shadows than the film curve gives on its own.
  c = mix(c, c * c * (3.0 - 2.0 * c), 0.3);

  vec2 v = (vUv - 0.5) * vec2(mix(1.0, uAspect, 0.35), 1.0);
  c *= 1.0 - smoothstep(0.32, 1.05, length(v)) * 0.52;
  float grain = hash12(gl_FragCoord.xy + fract(uTime * 7.3) * 391.0) + hash12(gl_FragCoord.yx + fract(uTime * 5.1) * 211.0) - 1.0;
  c += grain * 0.0125;
  gl_FragColor = vec4(c * uFade, 1.0);
}
`;

/** Renders the scene in HDR, then adds shafts, bloom, tone curve, vignette and grain. */
export class Pipeline {
  readonly look = {
    exposure: { value: 1 },
    bloom: { value: 0.085 },
    fade: { value: 0 },
    moon: { value: 1 },
  };

  private readonly geometry = new THREE.BufferGeometry();
  private readonly quad: THREE.Mesh;
  private readonly stage = new THREE.Scene();
  private readonly lens = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly frame: THREE.WebGLRenderTarget;
  private readonly shaft: THREE.WebGLRenderTarget;
  private readonly shaftSoft: THREE.WebGLRenderTarget;
  private readonly mips: THREE.WebGLRenderTarget[] = [];
  private readonly shaftMaterial: THREE.ShaderMaterial;
  private readonly softenMaterial: THREE.ShaderMaterial;
  private readonly downMaterial: THREE.ShaderMaterial;
  private readonly upMaterial: THREE.ShaderMaterial;
  private readonly finalMaterial: THREE.ShaderMaterial;
  private width = 1;
  private height = 1;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly quality: Quality,
    shared: Shared,
  ) {
    this.geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
    this.quad = new THREE.Mesh(this.geometry);
    this.quad.frustumCulled = false;
    this.stage.add(this.quad);

    const hdr: THREE.RenderTargetOptions = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    };
    this.frame = new THREE.WebGLRenderTarget(2, 2, {
      ...hdr,
      depthBuffer: true,
      samples: quality.samples,
      depthTexture: new THREE.DepthTexture(2, 2),
    });
    this.shaft = new THREE.WebGLRenderTarget(2, 2, hdr);
    this.shaftSoft = new THREE.WebGLRenderTarget(2, 2, hdr);
    for (let i = 0; i < 6; i++) this.mips.push(new THREE.WebGLRenderTarget(2, 2, hdr));

    const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, extra: Partial<THREE.ShaderMaterialParameters> = {}) =>
      new THREE.ShaderMaterial({ vertexShader: VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false, ...extra });

    this.shaftMaterial = pass(
      SHAFT,
      {
        tDepth: { value: this.frame.depthTexture },
        tCookie: shared.moonCookie,
        uUnproject: { value: new THREE.Matrix4() },
        uMoonMatrix: shared.moonMatrix,
        uEye: { value: new THREE.Vector3() },
        uMoonDir: { value: MOONLIGHT },
        uPicture: { value: new THREE.Vector3(0, PICTURE.y, PICTURE.z) },
        uTime: shared.time,
        uMoon: this.look.moon,
        uMemory: shared.memory,
      },
      { defines: { STEPS: quality.shaftSteps } },
    );
    this.softenMaterial = pass(SOFTEN, { tMap: { value: this.shaft.texture }, uTexel: { value: new THREE.Vector2() } });
    this.downMaterial = pass(DOWN, {
      tMap: { value: null },
      tShaft: { value: this.shaftSoft.texture },
      uTexel: { value: new THREE.Vector2() },
      uFirst: { value: 0 },
    });
    this.upMaterial = pass(
      UP,
      { tMap: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 } },
      { blending: THREE.AdditiveBlending, transparent: true },
    );
    this.finalMaterial = pass(FINAL, {
      tMap: { value: this.frame.texture },
      tShaft: { value: this.shaftSoft.texture },
      tBloom: { value: this.mips[0].texture },
      uExposure: this.look.exposure,
      uBloom: this.look.bloom,
      uFade: this.look.fade,
      uTime: shared.time,
      uMemory: shared.memory,
      uAspect: { value: 1 },
    });
  }

  resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.frame.setSize(width, height);
    const sw = Math.max(2, Math.round(width * this.quality.shaftScale));
    const sh = Math.max(2, Math.round(height * this.quality.shaftScale));
    this.shaft.setSize(sw, sh);
    this.shaftSoft.setSize(sw, sh);
    this.softenMaterial.uniforms.uTexel.value.set(1 / sw, 1 / sh);
    let w = width;
    let h = height;
    for (const mip of this.mips) {
      w = Math.max(2, Math.ceil(w / 2));
      h = Math.max(2, Math.ceil(h / 2));
      mip.setSize(w, h);
    }
    this.finalMaterial.uniforms.uAspect.value = width / height;
  }

  private draw(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.stage, this.lens);
  }

  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const { renderer } = this;
    renderer.setRenderTarget(this.frame);
    renderer.clear();
    renderer.render(scene, camera);

    const u = this.shaftMaterial.uniforms;
    u.uUnproject.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    u.uEye.value.setFromMatrixPosition(camera.matrixWorld);
    this.draw(this.shaftMaterial, this.shaft);
    this.draw(this.softenMaterial, this.shaftSoft);

    const down = this.downMaterial.uniforms;
    let source: THREE.Texture = this.frame.texture;
    let w = this.width;
    let h = this.height;
    this.mips.forEach((mip, i) => {
      down.tMap.value = source;
      down.uTexel.value.set(1 / w, 1 / h);
      down.uFirst.value = i === 0 ? 1 : 0;
      this.draw(this.downMaterial, mip);
      source = mip.texture;
      w = mip.width;
      h = mip.height;
    });
    const up = this.upMaterial.uniforms;
    for (let i = this.mips.length - 1; i > 0; i--) {
      const mip = this.mips[i];
      up.tMap.value = mip.texture;
      up.uTexel.value.set(1 / mip.width, 1 / mip.height);
      up.uGain.value = i === 1 ? 0.24 : 0.92;
      this.draw(this.upMaterial, this.mips[i - 1]);
    }
    this.draw(this.finalMaterial, null);
  }

  dispose() {
    this.geometry.dispose();
    this.frame.depthTexture?.dispose();
    [this.frame, this.shaft, this.shaftSoft, ...this.mips].forEach((t) => t.dispose());
    [this.shaftMaterial, this.softenMaterial, this.downMaterial, this.upMaterial, this.finalMaterial].forEach((m) => m.dispose());
  }
}
