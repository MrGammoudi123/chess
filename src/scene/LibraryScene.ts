import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bakeReflections, buildDust, buildFlames } from "./atmosphere";
import { buildChess, type ChessSet, type Piece } from "./chess";
import { BOARD_Y, HOME_SQUARE, MARKED_SQUARE, MOONLIGHT, PICTURE, ROOM, SQ, WARM, WINDOW, squareToWorld, type Quality, type Shared } from "./config";
import { buildFurniture, type Furniture } from "./furniture";
import { addRim, createMaterials, type Materials } from "./materials";
import { buildMemory, type Memory } from "./memory";
import { Pipeline } from "./post";
import { buildRoom, printMoonCookie } from "./room";
import { buildShelves } from "./shelves";
import { SurfaceBaker } from "./textures";
import { clamp01, damp, easeInOut, easeOut, lerp, smoothstep } from "./util";

/** Public asset URLs (the original Vite build imported these as modules). */
const pictureUrl = "/assets/memory.webp";
const depthUrl = "/assets/memory-depth.webp";
/** Next.js equivalent of the original `import.meta.env.DEV` guard. */
const DEV = process.env.NODE_ENV !== "production";

/** What the visitor should be told about right now. */
export type Phase = "ready" | "carrying" | "over" | "mate" | "memory";
/** Gentle corrections. */
export type Nudge = "square" | "piece" | "red" | "tap";

export interface SceneEvents {
  onPhase(phase: Phase): void;
  onNudge(nudge: Nudge): void;
  onOpen(): void;
  onLost(): void;
}

interface Motion {
  piece: Piece;
  from: THREE.Vector3;
  to: THREE.Vector3;
  t: number;
  duration: number;
  arc: number;
  done?: () => void;
}

interface Drag {
  piece: Piece;
  pointer: number;
  /** Height of the point that was grabbed, above the foot of the piece. */
  grip: number;
  offset: THREE.Vector2;
  startX: number;
  startY: number;
  travelled: number;
}

interface View {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

interface Glide {
  from: View;
  to: View;
  t: number;
  duration: number;
  delay: number;
}

/** Seconds of memory before it is complete, and when the caption joins in. */
const MEMORY_END = 6.6;
const SPEAK_AT = 3.5;
const MOON = 6.4;

const MARK = squareToWorld(MARKED_SQUARE.file, MARKED_SQUARE.rank);
const HOME = squareToWorld(HOME_SQUARE.file, HOME_SQUARE.rank);

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The painting could not be loaded."));
    image.src = url;
  });
}

export function judgeHardware(renderer: THREE.WebGLRenderer): Quality {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const software = /swiftshader|llvmpipe|software|basic render/i.test(name);
  const handheld = window.matchMedia("(pointer: coarse)").matches;
  const dpr = window.devicePixelRatio || 1;
  const large: Quality = {
    maxScale: Math.min(dpr, 2),
    minScale: 0.7,
    samples: dpr > 1.4 ? 2 : 4,
    shadowSize: 4096,
    cookieSize: 2048,
    candleShadow: true,
    shaftSteps: 24,
    shaftScale: 0.5,
    dust: 1000,
    surfaceSize: 1024,
  };
  if (DEV && new URLSearchParams(location.search).has("full")) return large;
  if (software) {
    return { ...large, maxScale: Math.min(dpr, 0.8), minScale: 0.45, samples: 0, shadowSize: 2048, candleShadow: false, shaftSteps: 12, shaftScale: 0.34, dust: 500, surfaceSize: 512 };
  }
  if (handheld || renderer.capabilities.maxTextureSize < 8192) {
    return { ...large, maxScale: Math.min(dpr, 1.6), minScale: 0.6, samples: 2, shadowSize: 2048, candleShadow: false, shaftSteps: 16, shaftScale: 0.4, dust: 600 };
  }
  return large;
}

export class LibraryScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly quality: Quality;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(44, 1, 0.05, 120);
  private readonly controls: OrbitControls;
  private readonly pipeline: Pipeline;
  private readonly materials: Materials;
  private readonly baker: SurfaceBaker;
  private readonly chess: ChessSet;
  private readonly furniture: Furniture;
  private readonly memory: Memory;
  private readonly dust: THREE.Points;
  private readonly owned: { dispose: () => void }[] = [];

  private readonly shared: Shared = {
    time: { value: 0 },
    memory: { value: 0 },
    moonMatrix: { value: new THREE.Matrix4() },
    moonCookie: { value: null },
  };

  private readonly moon: THREE.SpotLight;
  private readonly hemisphere: THREE.HemisphereLight;
  private readonly candle: THREE.PointLight;
  private readonly stand: THREE.PointLight;
  private readonly door: THREE.PointLight;
  private readonly glow: THREE.PointLight;
  private readonly recollection: THREE.SpotLight;

  private readonly rayCaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly grabPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hit = new THREE.Vector3();
  private readonly reach = new THREE.Vector2();
  private drag: Drag | null = null;
  private tap: { piece: Piece; x: number; y: number } | null = null;
  private motions: Motion[] = [];
  private glide: Glide | null = null;

  /** Seconds into the memory. Runs forwards while the queen holds the square, backwards when she leaves. */
  private readonly clock = { value: 0 };
  private flow: 1 | 0 | -1 = 0;
  private phase: Phase = "ready";
  private over = false;
  private whisper = 0;
  private rimTarget = 1;

  private readonly calm: boolean;
  private readonly observer: ResizeObserver;
  private frameId = 0;
  private last = 0;
  private age = 0;
  private scale: number;
  private shadowsStale = 4;
  private paceTime = 0;
  private paceCount = 0;
  private raises = 0;
  private opened = false;
  private closed = false;

  static async open(host: HTMLElement, events: SceneEvents, isWanted: () => boolean): Promise<LibraryScene | null> {
    const fonts = Promise.race([
      document.fonts.load('40px "IM Fell DW Pica"'),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => undefined);
    const [picture, depth] = await Promise.all([loadImage(pictureUrl), loadImage(depthUrl), fonts]);
    // Let the title paint before the main thread gets busy.
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
    return isWanted() ? new LibraryScene(host, events, picture, depth) : null;
  }

  private constructor(
    private readonly host: HTMLElement,
    private readonly events: SceneEvents,
    pictureImage: HTMLImageElement,
    depthImage: HTMLImageElement,
  ) {
    this.calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: "high-performance" });
    this.renderer = renderer;
    renderer.setPixelRatio(1);
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x04060b, 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    this.quality = judgeHardware(renderer);
    this.scale = this.quality.maxScale;

    const canvas = renderer.domElement;
    canvas.style.cssText = "display:block;width:100%;height:100%;outline:none;touch-action:none";
    // Registered before OrbitControls so that picking up a piece wins over orbiting.
    canvas.addEventListener("pointerdown", this.onPointerDown, { capture: true });
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    window.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("visibilitychange", this.onVisibility);
    host.appendChild(canvas);

    /* ---- surfaces ---- */
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.baker = new SurfaceBaker(renderer, this.quality.surfaceSize);
    this.materials = createMaterials(this.baker, anisotropy, this.quality.surfaceSize * 2);
    const rim = { value: 1 };
    addRim(this.materials.ivoryQueen, rim);

    /* ---- the library ---- */
    const { scene } = this;
    scene.fog = new THREE.FogExp2(0x070b16, 0.03);
    const room = buildRoom(this.materials, this.shared, new THREE.Vector3(-6.63, 1.05, -6.13));
    this.furniture = buildFurniture(this.materials);
    this.chess = buildChess(this.materials, this.shared, rim);

    const texture = (image: HTMLImageElement, space: THREE.ColorSpace) => {
      const t = new THREE.Texture(image);
      t.colorSpace = space;
      t.anisotropy = anisotropy;
      t.needsUpdate = true;
      this.owned.push(t);
      return t;
    };
    this.memory = buildMemory(
      this.materials,
      this.shared,
      texture(pictureImage, THREE.SRGBColorSpace),
      texture(depthImage, THREE.NoColorSpace),
      new THREE.Vector3(MARK.x, BOARD_Y + 0.04, MARK.z),
    );
    this.dust = buildDust(this.quality.dust, this.shared);
    scene.add(
      room.group,
      buildShelves(this.materials),
      this.furniture.group,
      this.chess.group,
      this.memory.group,
      this.dust,
      buildFlames(this.furniture.wicks, this.shared, this.clock),
    );

    /* ---- light ---- */
    // The moon: a very distant spotlight, so its rays are all but parallel and
    // its cone covers only the windows. The cookie gives it their shape.
    const moon = new THREE.SpotLight(new THREE.Color().setRGB(0.6, 0.77, 1.0), MOON, 0, 0.0685, 0.04, 0);
    moon.position.copy(new THREE.Vector3(0, BOARD_Y, 0).addScaledVector(MOONLIGHT, -60));
    moon.target.position.set(WINDOW.plane, 2.92, WINDOW.centres[1]);
    moon.castShadow = true;
    moon.shadow.mapSize.setScalar(this.quality.shadowSize);
    moon.shadow.camera.near = 50;
    moon.shadow.camera.far = 76;
    moon.shadow.bias = -0.0003;
    moon.shadow.normalBias = 0.006;
    moon.shadow.radius = this.quality.shadowSize > 2048 ? 3 : 1.8;
    scene.add(moon, moon.target);
    this.moon = moon;
    const cookie = printMoonCookie(renderer, room, moon, this.quality.cookieSize);
    moon.map = cookie.texture;
    this.shared.moonCookie.value = cookie.texture;
    this.shared.moonMatrix.value = moon.shadow.matrix;
    this.owned.push(cookie);

    this.hemisphere = new THREE.HemisphereLight(new THREE.Color().setRGB(0.32, 0.47, 0.86), new THREE.Color().setRGB(0.2, 0.17, 0.16), 0.62);

    const flame = new THREE.Color().setRGB(1, 0.55, 0.22);
    this.candle = new THREE.PointLight(flame, 0.42, 7, 2);
    this.candle.position.set(-0.73, 1.115, -0.36);
    this.candle.castShadow = this.quality.candleShadow;
    this.candle.shadow.mapSize.setScalar(1024);
    this.candle.shadow.camera.near = 0.05;
    this.candle.shadow.camera.far = 7;
    this.candle.shadow.bias = -0.002;
    this.candle.shadow.normalBias = 0.004;
    this.candle.shadow.radius = 3;
    this.stand = new THREE.PointLight(flame, 3.2, 9, 2);
    this.stand.position.set(2.15, 1.78, -3.45);
    this.door = new THREE.PointLight(flame, 4.2, 10, 2);
    this.door.position.set(0, 2.3, 4.55);
    this.glow = new THREE.PointLight(WARM, 0, 9, 1.8);
    this.glow.position.set(0, PICTURE.y - 0.1, -3.7);

    this.recollection = new THREE.SpotLight(WARM, 0, 0, 0.98, 1, 1.25);
    this.recollection.position.set(0, PICTURE.y, PICTURE.z + 0.3);
    this.recollection.target.position.set(0, 0.75, 0.4);
    this.recollection.castShadow = true;
    this.recollection.shadow.mapSize.setScalar(this.quality.shadowSize / 2);
    this.recollection.shadow.camera.near = 0.6;
    this.recollection.shadow.camera.far = 12;
    this.recollection.shadow.bias = -0.0006;
    this.recollection.shadow.normalBias = 0.008;
    this.recollection.shadow.radius = 4;
    scene.add(this.hemisphere, this.candle, this.stand, this.door, this.glow, this.recollection, this.recollection.target);

    const reflections = bakeReflections(renderer);
    scene.environment = reflections.texture;
    scene.environmentIntensity = 0.62;
    this.owned.push(reflections);

    /* ---- eye ---- */
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.rotateSpeed = 0.55;
    this.controls.zoomSpeed = 0.7;
    this.controls.panSpeed = 0.6;
    this.controls.minDistance = 0.9;
    this.controls.maxDistance = 6.4;
    this.controls.minPolarAngle = 0.3;
    this.controls.maxPolarAngle = 1.86;
    this.controls.addEventListener("start", () => (this.glide = null));

    this.pipeline = new Pipeline(renderer, this.quality, this.shared);
    this.owned.push(this.pipeline);

    this.resize();
    const table = this.view("table");
    if (this.calm) this.apply(table);
    else {
      const wide: View = {
        position: table.position.clone().add(new THREE.Vector3(0.75, 0.85, 1.25)),
        target: table.target.clone().add(new THREE.Vector3(-0.1, 0.75, -0.4)),
        fov: table.fov + 4,
      };
      this.apply(wide);
      this.glide = { from: wide, to: table, t: 0, duration: 5.2, delay: 0.5 };
    }

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.last = performance.now();
    this.frameId = requestAnimationFrame(this.tick);

    if (DEV) (window as unknown as { library: LibraryScene }).library = this;
  }

  /* ------------------------------- public moves ------------------------------- */

  /** Plays the winning move without a drag, for keyboards, switches and tired hands. */
  finish() {
    if (this.drag || this.flow === 1) return;
    const { queen } = this.chess;
    this.setPhase("carrying");
    this.motions = this.motions.filter((m) => m.piece !== queen);
    this.send(queen, MARK, this.calm ? 0.5 : 1.7, 0.15, () => this.strike());
  }

  /** Returns the queen to d3 and lets the picture fade. */
  takeBack() {
    if (this.drag) return;
    const { queen } = this.chess;
    this.motions = this.motions.filter((m) => m.piece !== queen);
    this.send(queen, HOME, this.calm ? 0.5 : 1.5, 0.15);
    this.forget();
    this.setPhase("ready");
    this.look("table", 0.25, 3);
  }

  /**
   * Screen position of a square in the puzzle room. Read-only QA instrumentation
   * for the automated pointer tests; it changes nothing about the puzzle.
   */
  probeSquare(square: string, lift = 0.03): { x: number; y: number } | null {
    if (!/^[a-h][1-8]$/.test(square)) return null;
    const file = "abcdefgh".indexOf(square[0]!);
    const rank = Number(square[1]) - 1;
    const point = squareToWorld(file, rank, BOARD_Y + lift).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((point.x + 1) / 2) * r.width, y: r.top + ((1 - point.y) / 2) * r.height };
  }

  dispose() {
    this.closed = true;
    cancelAnimationFrame(this.frameId);
    this.observer.disconnect();
    this.controls.dispose();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener("pointerdown", this.onPointerDown, { capture: true });
    canvas.removeEventListener("pointermove", this.onPointerMove);
    canvas.removeEventListener("pointerup", this.onPointerUp);
    canvas.removeEventListener("pointercancel", this.onPointerCancel);
    canvas.removeEventListener("webglcontextlost", this.onContextLost);
    window.removeEventListener("keydown", this.onKeyDown);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      mesh.geometry?.dispose();
      const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
      for (const material of list) {
        for (const value of Object.values(material)) if (value instanceof THREE.Texture) value.dispose();
        material.dispose();
      }
      (o as THREE.Light).dispose?.();
    });
    this.owned.forEach((o) => o.dispose());
    this.baker.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
  }

  /* ----------------------------------- eye ------------------------------------ */

  private view(name: "table" | "memory"): View {
    const aspect = this.camera.aspect;
    // 0 on a phone held upright, 1 on a desktop.
    const wide = smoothstep(0.55, 1.55, aspect);
    const at = (a: [number, number, number], b: [number, number, number]) => new THREE.Vector3(...a).lerp(new THREE.Vector3(...b), wide);
    if (name === "table") {
      return { position: at([0.62, 2.5, 3.35], [1.36, 2.12, 2.72]), target: at([0, 1.45, -0.9], [-0.15, 1.41, -0.78]), fov: lerp(62, 47, wide) };
    }
    return { position: at([0.1, 1.42, 2.3], [0.4, 1.33, 2.0]), target: at([0, 1.66, -1.2], [-0.01, 1.56, -1.2]), fov: lerp(52, 32, wide) };
  }

  private apply(view: View) {
    this.camera.position.copy(view.position);
    this.controls.target.copy(view.target);
    this.camera.fov = view.fov;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private look(name: "table" | "memory", delay: number, duration: number) {
    const to = this.view(name);
    if (this.calm) {
      this.apply(to);
      return;
    }
    this.glide = {
      from: { position: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov },
      to,
      t: 0,
      duration,
      delay,
    };
  }

  private moveEye(dt: number) {
    const { glide, camera, controls } = this;
    if (glide) {
      if (glide.delay > 0) glide.delay -= dt;
      else {
        glide.t = Math.min(1, glide.t + dt / glide.duration);
        const e = easeInOut(glide.t);
        camera.position.lerpVectors(glide.from.position, glide.to.position, e);
        controls.target.lerpVectors(glide.from.target, glide.to.target, e);
        camera.fov = lerp(glide.from.fov, glide.to.fov, e);
        camera.updateProjectionMatrix();
        if (glide.t >= 1) this.glide = null;
      }
    }
    controls.target.clamp(TARGET_MIN, TARGET_MAX);
    controls.update(Math.min(dt, 0.1));
    // Keep the visitor inside the walls.
    camera.position.clamp(EYE_MIN, EYE_MAX);
    camera.updateMatrixWorld();
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    const bw = Math.max(2, Math.round(w * this.scale));
    const bh = Math.max(2, Math.round(h * this.scale));
    this.renderer.setSize(bw, bh, false);
    this.pipeline.resize(bw, bh);
    const before = this.camera.aspect;
    this.camera.aspect = w / h;
    // On wide screens the words sit bottom left, so the room is composed a little to the right.
    const shift = smoothstep(1.2, 1.7, w / h) * 0.055;
    this.camera.setViewOffset(w, h, -w * shift, 0, w, h);
    this.camera.updateProjectionMatrix();
    if (this.opened && Math.abs(before - this.camera.aspect) > 0.25 && !this.drag) {
      this.look(this.flow === 1 ? "memory" : "table", 0, 0.8);
    }
  }

  /* ---------------------------------- hands ----------------------------------- */

  private aim(e: PointerEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private pick(): { piece: Piece; point: THREE.Vector3 } | null {
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    const hits = this.rayCaster.intersectObjects(this.chess.pieces.map((p) => p.proxy), false);
    if (!hits.length) return null;
    // The queen has the move, so she wins when pieces overlap on screen.
    const best = hits.find((h) => h.object === this.chess.queen.proxy) ?? hits[0];
    const piece = this.chess.pieces.find((p) => p.proxy === best.object)!;
    return { piece, point: best.point };
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (this.drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    this.aim(e);
    const found = this.pick();
    this.tap = null;
    if (!found) return;
    const { piece, point } = found;
    if (piece.side === "red") {
      this.tap = { piece, x: e.clientX, y: e.clientY };
      return;
    }
    this.controls.enabled = false;
    this.glide = null;
    this.motions = this.motions.filter((m) => m.piece !== piece);
    const at = piece.root.position;
    this.drag = {
      piece,
      pointer: e.pointerId,
      grip: Math.min(piece.height, Math.max(0.01, point.y - at.y)),
      offset: new THREE.Vector2(at.x - point.x, at.z - point.z),
      startX: e.clientX,
      startY: e.clientY,
      travelled: 0,
    };
    this.reach.set(at.x, at.z);
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.renderer.domElement.style.cursor = "grabbing";
    this.setPhase("carrying");
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (this.drag) {
      if (e.pointerId !== this.drag.pointer) return;
      this.aim(e);
      this.drag.travelled = Math.max(this.drag.travelled, Math.hypot(e.clientX - this.drag.startX, e.clientY - this.drag.startY));
      return;
    }
    if (e.pointerType !== "mouse" || e.buttons) return;
    this.aim(e);
    const found = this.pick();
    const canLift = found?.piece.side === "white";
    this.rimTarget = found?.piece === this.chess.queen ? 1.9 : 1;
    this.renderer.domElement.style.cursor = canLift ? "grab" : "";
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (this.tap && Math.hypot(e.clientX - this.tap.x, e.clientY - this.tap.y) < 6 && this.clock.value === 0) this.events.onNudge("red");
    this.tap = null;
    if (this.drag?.pointer === e.pointerId) {
      this.aim(e);
      this.follow();
      this.release(true);
    }
  };

  private readonly onPointerCancel = (e: PointerEvent) => {
    if (this.drag?.pointer === e.pointerId) this.release(false);
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.drag) this.release(false);
  };

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    if (!this.closed) this.events.onLost();
  };

  private readonly onVisibility = () => {
    this.last = performance.now();
    this.paceTime = this.paceCount = 0;
  };

  /** Finds where on the board the held piece should be, keeping the gripped point under the pointer. */
  private follow() {
    const { drag } = this;
    if (!drag) return;
    const at = drag.piece.root.position;
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    this.grabPlane.constant = -(at.y + drag.grip);
    const ray = this.rayCaster.ray;
    if (ray.direction.y < -0.015 && ray.intersectPlane(this.grabPlane, this.hit)) {
      this.reach.set(this.hit.x + drag.offset.x, this.hit.z + drag.offset.y);
      const far = this.reach.length();
      if (far > 0.92) this.reach.multiplyScalar(0.92 / far);
    }
    const d = Math.hypot(this.reach.x - MARK.x, this.reach.y - MARK.z);
    this.over = d < SQ * 0.95;
  }

  private release(placed: boolean) {
    const { drag } = this;
    if (!drag) return;
    this.drag = null;
    const canvas = this.renderer.domElement;
    if (canvas.hasPointerCapture(drag.pointer)) canvas.releasePointerCapture(drag.pointer);
    canvas.style.cursor = "";
    this.controls.enabled = true;
    const { piece } = drag;
    const { queen } = this.chess;
    const onMark = placed && this.over;
    this.over = false;

    if (piece === queen && onMark) {
      this.send(queen, MARK, 0.24, 0, () => this.strike());
      return;
    }
    const far = Math.hypot(this.reach.x - piece.home.x, this.reach.y - piece.home.z);
    this.send(piece, piece.home, 0.35 + far * 0.55, 0.05 + far * 0.08);
    this.setPhase(this.flow === 1 ? (this.clock.value > SPEAK_AT ? "memory" : "mate") : "ready");
    if (!placed) return;
    if (piece !== queen) this.events.onNudge("piece");
    else if (drag.travelled < 6) this.events.onNudge("tap");
    else if (far > SQ * 0.6) this.events.onNudge("square");
  }

  private send(piece: Piece, to: THREE.Vector3, duration: number, arc: number, done?: () => void) {
    this.motions.push({ piece, from: piece.root.position.clone(), to: to.clone(), t: 0, duration, arc, done });
  }

  /** The queen has landed on h7. */
  private strike() {
    const already = this.clock.value > SPEAK_AT;
    this.flow = 1;
    this.setPhase(already ? "memory" : "mate");
    if (!already) this.look("memory", 0.7, 3.6);
  }

  private forget() {
    if (this.flow === 1) this.clock.value = Math.min(this.clock.value, 5.4);
    if (this.clock.value > 0) this.flow = -1;
  }

  private setPhase(phase: Phase) {
    if (phase === this.phase) return;
    this.phase = phase;
    this.events.onPhase(phase);
  }

  /* ---------------------------------- frame ----------------------------------- */

  private readonly tick = (now: number) => {
    if (this.closed) return;
    this.frameId = requestAnimationFrame(this.tick);
    const raw = Math.max(0.0005, (now - this.last) / 1000);
    this.last = now;
    // Slow machines should still see the story at the right speed, so only absurd gaps are cut.
    const dt = Math.min(raw, 2.5);
    this.age += dt;
    this.shared.time.value += this.calm ? dt * 0.25 : dt;

    this.movePieces(dt);
    this.remember(dt);
    this.moveEye(dt);
    this.lightRoom(dt);

    if (this.shadowsStale > 0) {
      this.shadowsStale--;
      this.renderer.shadowMap.needsUpdate = true;
    }
    const px = this.renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
    (this.dust.material as THREE.ShaderMaterial).uniforms.uPixels.value = px;
    this.memory.stream.uniforms.uPixels.value = px;
    this.pipeline.look.fade.value = easeOut(clamp01(this.age / 1.6));
    this.pipeline.render(this.scene, this.camera);

    if (!this.opened) {
      this.opened = true;
      this.age = 0;
      this.last = performance.now();
      this.events.onOpen();
      return;
    }
    this.pace(raw);
  };

  private movePieces(dt: number) {
    const { chess, drag } = this;
    let moved = false;

    if (drag) {
      this.follow();
      const at = drag.piece.root.position;
      const isQueen = drag.piece === chess.queen;
      const d = Math.hypot(this.reach.x - MARK.x, this.reach.y - MARK.z);
      const pull = isQueen ? smoothstep(SQ * 1.15, SQ * 0.25, d) * 0.8 : 0;
      const tx = lerp(this.reach.x, MARK.x, pull);
      const tz = lerp(this.reach.y, MARK.z, pull);

      // Rise just enough to clear whatever is underneath.
      let lift = this.over ? 0.022 : 0.045;
      for (const other of chess.pieces) {
        if (other === drag.piece) continue;
        const gap = Math.hypot(at.x - other.root.position.x, at.z - other.root.position.z) - drag.piece.radius - other.radius;
        lift = Math.max(lift, (other.height + 0.014) * smoothstep(0.045, -0.004, gap));
      }
      const px = at.x;
      const pz = at.z;
      at.x = damp(at.x, tx, 24, dt);
      at.z = damp(at.z, tz, 24, dt);
      at.y = damp(at.y, BOARD_Y + lift, 13, dt);

      // The foot trails behind the hand.
      const vx = (at.x - px) / dt;
      const vz = (at.z - pz) / dt;
      const root = drag.piece.root;
      root.rotation.z = damp(root.rotation.z, THREE.MathUtils.clamp(-vx * 0.24, -0.34, 0.34), 10, dt);
      root.rotation.x = damp(root.rotation.x, THREE.MathUtils.clamp(vz * 0.24, -0.34, 0.34), 10, dt);
      moved = true;

      if (isQueen) {
        this.whisper = damp(this.whisper, Math.pow(smoothstep(SQ * 4.6, SQ * 0.3, d), 1.6), 6, dt);
        if (this.flow === 1 && d > SQ * 0.9) this.forget();
        this.setPhase(this.over ? "over" : "carrying");
      }
      const u = chess.overlay.uniforms;
      const file = Math.round(at.x / SQ + 3.5);
      const rank = Math.round(3.5 - at.z / SQ);
      const onBoard = file >= 0 && file < 8 && rank >= 0 && rank < 8;
      const marked = file === MARKED_SQUARE.file && rank === MARKED_SQUARE.rank;
      if (onBoard) u.uHover.value.set((file - 3.5) * SQ, (3.5 - rank) * SQ);
      u.uHoverGlow.value = damp(u.uHoverGlow.value, onBoard && !marked ? 1 : 0, 12, dt);
    } else {
      this.whisper = damp(this.whisper, 0, 3, dt);
      chess.overlay.uniforms.uHoverGlow.value = damp(chess.overlay.uniforms.uHoverGlow.value, 0, 12, dt);
    }

    for (const m of [...this.motions]) {
      m.t = Math.min(1, m.t + dt / m.duration);
      const e = easeInOut(m.t);
      const { root } = m.piece;
      root.position.lerpVectors(m.from, m.to, e);
      root.position.y += Math.sin(Math.PI * e) * m.arc;
      root.rotation.x = damp(root.rotation.x, 0, 14, dt);
      root.rotation.z = damp(root.rotation.z, 0, 14, dt);
      moved = true;
      if (m.t >= 1) {
        root.position.copy(m.to);
        root.rotation.set(0, 0, 0);
        this.motions.splice(this.motions.indexOf(m), 1);
        m.done?.();
      }
    }
    if (moved) {
      chess.updateContact();
      this.shadowsStale = 2;
    }
  }

  /** Every consequence of the move is a function of one clock, so it can be undone by running it back. */
  private remember(dt: number) {
    const before = this.clock.value;
    if (this.flow === 1) this.clock.value = Math.min(MEMORY_END, before + dt);
    else if (this.flow === -1) {
      this.clock.value = Math.max(0, before - dt * 2.3);
      if (this.clock.value === 0) this.flow = 0;
    }
    const t = this.clock.value;
    if (this.flow === 1 && before < SPEAK_AT && t >= SPEAK_AT && !this.drag) this.setPhase("memory");

    this.shared.memory.value = smoothstep(1.2, 5.0, t);
    this.memory.picture.uniforms.uReveal.value = clamp01((t - 1.35) / 4.4);
    this.memory.picture.uniforms.uWhisper.value = this.whisper * (this.calm ? 0.8 : 0.82 + 0.18 * Math.sin(this.shared.time.value * 2.1));
    this.memory.stream.uniforms.uFlow.value = this.calm ? 0 : clamp01((t - 0.1) / 3.4);
    this.chess.overlay.uniforms.uRipple.value = this.flow === 1 ? clamp01(t / 1.5) : 0;
    this.furniture.lastMove.opacity = smoothstep(0.9, 1.8, t) * 0.95;

    // The red king lies down: a fall, a knock, a small rock back.
    const f = clamp01((t - 0.3) / 0.62);
    const settle = clamp01((t - 0.92) / 0.5);
    const angle = 1.63 * f * f * (2.2 - 1.2 * f) - Math.sin(settle * Math.PI) * 0.075 * (1 - settle);
    if (this.chess.kingHinge.rotation.z !== -angle) {
      this.chess.kingHinge.rotation.z = -angle;
      this.shadowsStale = 2;
    }
    if (before !== t) this.recollection.shadow.needsUpdate = true;
  }

  private lightRoom(dt: number) {
    const t = this.shared.time.value;
    const memory = this.shared.memory.value;
    const waver = (seed: number) =>
      1 + 0.06 * Math.sin(t * 7.1 + seed) * Math.sin(t * 3.3 + seed * 2.3) + 0.035 * Math.sin(t * 12.7 + seed * 1.9);
    const cloud = 0.95 + 0.05 * Math.sin(t * 0.17) + 0.03 * Math.sin(t * 0.41 + 1.2);

    this.moon.intensity = MOON * cloud * (1 - 0.3 * memory);
    this.pipeline.look.moon.value = cloud * (1 - 0.35 * memory);
    this.hemisphere.intensity = lerp(0.62, 0.7, memory);
    this.candle.intensity = 0.42 * waver(0);
    this.stand.intensity = 3.2 * waver(2.1);
    this.door.intensity = 4.2 * waver(4.4);
    this.glow.intensity = 3.4 * memory * (0.96 + 0.04 * Math.sin(t * 0.63));
    this.recollection.intensity = 19 * memory * (0.96 + 0.04 * Math.sin(t * 0.63));
    this.materials.waxCold.emissiveIntensity = 0.85 * smoothstep(2.6, 4.6, this.clock.value);
    this.scene.environmentIntensity = 0.62 + 0.2 * memory;
    this.pipeline.look.exposure.value = 1.16 - 0.1 * memory;
    this.pipeline.look.bloom.value = 0.085 + 0.03 * memory;

    // Marks on the board belong to the moment before the move.
    const u = this.chess.overlay.uniforms;
    const placed = this.flow === 1;
    const carryingQueen = this.drag?.piece === this.chess.queen || this.motions.some((m) => m.piece === this.chess.queen);
    u.uMarkGlow.value = damp(u.uMarkGlow.value, placed ? 0 : this.over ? 2.1 : carryingQueen ? 1.45 : 1, 7, dt);
    u.uHomeGlow.value = damp(u.uHomeGlow.value, placed || carryingQueen ? 0 : 1, 7, dt);
    u.uTrail.value = damp(u.uTrail.value, placed || carryingQueen ? 0 : 1, 5, dt);
    this.chess.rim.value = damp(this.chess.rim.value, placed ? 0.25 : this.drag?.piece === this.chess.queen ? 1.5 : this.rimTarget * (0.8 + 0.2 * Math.sin(t * 1.6)), 8, dt);

    // The painting is a window: near things slide against far ones as you move.
    const eye = this.camera.position;
    const away = Math.max(1.2, eye.z - PICTURE.z);
    this.memory.picture.uniforms.uParallax.value.set(
      THREE.MathUtils.clamp(eye.x / away, -1, 1) * 0.045,
      THREE.MathUtils.clamp((eye.y - PICTURE.y) / away, -1, 1) * 0.04,
    );
    this.furniture.spheres.rotation.y = t * 0.09;
  }

  /** Trades resolution for smoothness when a machine cannot keep up. */
  private pace(raw: number) {
    if (raw > 3) return;
    this.paceTime += raw;
    this.paceCount++;
    if (this.paceCount < 40 && !(this.paceTime > 3 && this.paceCount > 4)) return;
    const mean = this.paceTime / this.paceCount;
    this.paceTime = this.paceCount = 0;
    let next = this.scale;
    if (mean > 0.027 && this.scale > this.quality.minScale) {
      next = Math.max(this.quality.minScale, this.scale * THREE.MathUtils.clamp(Math.sqrt(0.019 / mean), 0.6, 0.9));
    } else if (mean < 0.0175 && this.scale < this.quality.maxScale && this.raises < 2) {
      this.raises++;
      next = Math.min(this.quality.maxScale, this.scale * 1.15);
    }
    if (Math.abs(next - this.scale) > 0.01) {
      this.scale = next;
      this.resize();
    }
  }
}

const TARGET_MIN = new THREE.Vector3(-2.4, 0.5, -3.6);
const TARGET_MAX = new THREE.Vector3(2.4, 3.6, 2.4);
const EYE_MIN = new THREE.Vector3(-ROOM.halfW + 0.55, 0.3, ROOM.back + 0.95);
const EYE_MAX = new THREE.Vector3(ROOM.halfW - 0.55, 5.6, ROOM.front - 0.55);
