import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bakeReflections, buildDust, buildFlames } from "./atmosphere";
import { createPieceKit, type Kind, type PieceKit } from "./chess";
import { BOARD_SPAN, BOARD_Y, MOONLIGHT, PICTURE, SQ, TABLE_Y, WINDOW, squareToWorld, type Quality, type Shared } from "./config";
import { buildCoordinates, buildTrays, ContactShadows, paintMemento, traySlot, TRAY_SCALE } from "./extras";
import { buildFurniture, type Furniture } from "./furniture";
import { judgeHardware } from "./LibraryScene";
import { createMaterials, type Materials } from "./materials";
import { buildMemory, type Memory } from "./memory";
import { Pipeline } from "./post";
import { applyPreset } from "./quality";
import { buildRoom, printMoonCookie } from "./room";
import { buildShelves } from "./shelves";
import { SurfaceBaker } from "./textures";
import { clamp01, damp, easeInOut, easeOut, lerp, smoothstep } from "./util";
import { ARC, LANDING_AT, moveSeconds, type AnimationSpeed } from "@/lib/motion";
import { trackPieces, transitionOf, type Tracked, type TrackedPiece } from "@/lib/pieces";
import type { QualityPreset, ViewMode } from "@/lib/settings";

/**
 * The playing board inside the moonlit library: used by the menu, local play,
 * the computer opponent and private rooms.
 *
 * Everything here is presentation. It receives a confirmed SAN history and
 * reconciles stable 3D pieces with it; it never decides legality and no
 * animation ever delays a state change.
 */

export type PlayerSide = "white" | "black";
export type { ViewMode };
export type Mood = "friend" | "computer" | "puzzle" | "settings" | "local" | null;

export interface BoardEvents {
  onReady(): void;
  onLost(): void;
  /** The player finished a gesture on one of their own pieces. */
  onMoveRequest(from: string, to: string): void;
  onSelect(square: string | null): void;
  onCinematic(running: boolean): void;
}

export interface BoardState {
  moves: readonly string[];
  /** Whose side faces the camera. */
  mySide: PlayerSide;
  /** The colour that may be picked up now, or null. */
  movable: "w" | "b" | null;
  checkSquare: string | null;
  lastMove: { from: string; to: string } | null;
  /** Set once the game is over. */
  end: { reason: string; result: string } | null;
  /** A move awaiting confirmation: shown in place, not yet part of the history. */
  pending: { from: string; to: string } | null;
  hint: { from: string; to: string } | null;
  /** Changes when a different game is put on the table. */
  game: number;
}

export interface SceneOptions {
  quality: QualityPreset;
  lowPower: boolean;
  calm: boolean;
  speed: AnimationSpeed;
  coordinates: boolean;
  markers: boolean;
  cinematics: boolean;
  /** Menu backdrop: no input, slow directed camera. */
  attract: boolean;
}

interface Motion {
  from: THREE.Vector3;
  to: THREE.Vector3;
  t: number;
  duration: number;
  arc: number;
  scaleFrom: number;
  scaleTo: number;
  /** Pieces do not squash or anticipate when merely being resettled. */
  weighty: boolean;
  promoteTo: Kind | null;
}

interface LivePiece {
  id: string;
  kind: Kind;
  colour: "w" | "b";
  root: THREE.Group;
  /** Tipping pivot for a fallen king. */
  hinge: THREE.Group;
  body: THREE.Mesh;
  proxy: THREE.Mesh;
  height: number;
  radius: number;
  square: string | null;
  goal: THREE.Vector3;
  motion: Motion | null;
}

interface View {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
}

interface Cinematic {
  start: number;
  king: LivePiece;
  winner: LivePiece | null;
  camera: boolean;
  from: View;
  close: View;
  rest: View;
}

const FILES = "abcdefgh";
const ROOM_MIN = new THREE.Vector3(-4.4, 0.55, -4.35);
const ROOM_MAX = new THREE.Vector3(4.4, 5.4, 4.6);
const MOON_POWER = 6.4;

const KIND: Record<string, Kind> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen", k: "king" };
const LETTER: Record<Kind, keyof typeof ARC> = { pawn: "p", knight: "n", bishop: "b", rook: "r", queen: "q", king: "k" };

const fileOf = (square: string) => FILES.indexOf(square[0]!);
const rankOf = (square: string) => Number(square[1]) - 1;
const bySquare = (square: string, y = BOARD_Y) => squareToWorld(fileOf(square), rankOf(square), y);

/** Piece placement from a FEN, for display-only consumers. */
export function parseFen(fen: string): { square: string; type: string; colour: "w" | "b" }[] {
  const out: { square: string; type: string; colour: "w" | "b" }[] = [];
  fen
    .split(" ")[0]!
    .split("/")
    .forEach((row, r) => {
      let file = 0;
      for (const ch of row) {
        if (ch >= "1" && ch <= "8") file += Number(ch);
        else {
          out.push({ square: `${FILES[file]}${8 - r}`, type: ch.toLowerCase(), colour: ch === ch.toUpperCase() ? "w" : "b" });
          file++;
        }
      }
    });
  return out;
}

function isSoftware(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  return /swiftshader|llvmpipe|software|basic render/i.test(name);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The painting could not be loaded."));
    image.src = url;
  });
}

export class BoardScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly quality: Quality;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(46, 1, 0.05, 120);
  private readonly controls: OrbitControls;
  private readonly pipeline: Pipeline;
  private readonly materials: Materials;
  private readonly baker: SurfaceBaker;
  private readonly furniture: Furniture;
  private readonly memory: Memory;
  private readonly dust: THREE.Points;
  private readonly kit: PieceKit = createPieceKit();
  private readonly owned: { dispose(): void }[] = [];
  private readonly board = new THREE.Group();
  private readonly proxyGeometry = new Map<Kind, THREE.BufferGeometry>();
  private readonly proxyMaterial = new THREE.MeshBasicMaterial();

  private readonly shared: Shared = {
    time: { value: 0 },
    memory: { value: 0 },
    moonMatrix: { value: new THREE.Matrix4() },
    moonCookie: { value: null },
  };
  private readonly clock = { value: 0 };

  private readonly moon: THREE.SpotLight;
  private readonly hemisphere: THREE.HemisphereLight;
  private readonly candle: THREE.PointLight;
  private readonly stand: THREE.PointLight;
  private readonly door: THREE.PointLight;
  /** One shared accent light: every extra light costs every pixel, lit or not. */
  private readonly accent: THREE.PointLight;
  /** Strength of the golden light wanted by the cinematic or a promotion this frame. */
  private gold = 0;
  private readonly goldAt = new THREE.Vector3();

  private readonly rayCaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -BOARD_Y);
  private readonly grabPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hit = new THREE.Vector3();
  private readonly reach = new THREE.Vector2();

  private readonly pieces = new Map<string, LivePiece>();
  private tracked: Tracked | null = null;
  private moves: string[] | null = null;
  private state: BoardState = { moves: [], mySide: "white", movable: null, checkSquare: null, lastMove: null, end: null, pending: null, hint: null, game: 0 };
  private legalFor: (square: string) => string[] = () => [];

  private drag: { piece: LivePiece; pointer: number; grip: number; offset: THREE.Vector2; startX: number; startY: number; travelled: number } | null = null;
  private selected: string | null = null;
  private hover: string | null = null;
  private viewMode: ViewMode = "library";
  private glide: { from: View; to: View; t: number; duration: number } | null = null;

  private readonly ring: THREE.Mesh;
  private readonly checkTile: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly checkRing: THREE.Mesh;
  private readonly hintDots: THREE.Mesh[] = [];
  private readonly lastTiles: THREE.Mesh[] = [];
  private readonly hintTiles: THREE.Mesh[] = [];
  private readonly drawRings: THREE.Mesh[] = [];
  private readonly coordinates: ReturnType<typeof buildCoordinates>;
  private readonly contacts: ContactShadows;
  private readonly memento: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;

  private cinematic: Cinematic | null = null;
  private cinematicPlayed = false;
  private fallen: { piece: LivePiece; axis: THREE.Vector3; pivot: THREE.Vector3; angle: number; amount: number } | null = null;
  private checkSince = 0;
  private presence = false;
  private presenceGlow = 0;
  private mood: Mood = null;
  private moodGlow = { chair: 0, frame: 0 };
  private introAt = 0;

  private readonly observer: ResizeObserver;
  private frameId = 0;
  private last = 0;
  private age = 0;
  private scale: number;
  private paceSum = 0;
  private paceCount = 0;
  private paceFast = 0;
  private shadowsStale = 4;
  private opened = false;
  private closed = false;

  static async open(host: HTMLElement, events: BoardEvents, options: SceneOptions, isWanted: () => boolean): Promise<BoardScene | null> {
    const fonts = Promise.race([
      document.fonts.load('40px "IM Fell DW Pica"'),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => undefined);
    const [picture, depth] = await Promise.all([loadImage("/assets/memory.webp"), loadImage("/assets/memory-depth.webp"), fonts]);
    // Let the interface paint and accept input before the main thread gets busy.
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
    return isWanted() ? new BoardScene(host, events, options, picture, depth) : null;
  }

  private constructor(
    private readonly host: HTMLElement,
    private readonly events: BoardEvents,
    private options: SceneOptions,
    pictureImage: HTMLImageElement,
    depthImage: HTMLImageElement,
  ) {
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: options.lowPower ? "low-power" : "high-performance" });
    this.renderer = renderer;
    renderer.setPixelRatio(1);
    renderer.autoClear = false;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setClearColor(0x04060b, 1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    this.quality = applyPreset(judgeHardware(renderer), options.quality, options.lowPower, isSoftware(renderer), window.devicePixelRatio || 1);
    this.scale = this.quality.maxScale;

    const canvas = renderer.domElement;
    canvas.style.cssText = "display:block;width:100%;height:100%;outline:none;touch-action:none";
    canvas.addEventListener("pointerdown", this.onPointerDown, { capture: true });
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    window.addEventListener("keydown", this.onKeyDown);
    if (options.attract) window.addEventListener("pointerdown", this.onSkip);
    document.addEventListener("visibilitychange", this.onVisibility);
    host.appendChild(canvas);

    /* ---- the library, as the puzzle builds it ---- */
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.baker = new SurfaceBaker(renderer, this.quality.surfaceSize);
    this.materials = createMaterials(this.baker, anisotropy, this.quality.surfaceSize * 2);
    const { scene } = this;
    scene.fog = new THREE.FogExp2(0x070b16, 0.03);
    const room = buildRoom(this.materials, this.shared, new THREE.Vector3(-6.63, 1.05, -6.13));
    this.furniture = buildFurniture(this.materials);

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
      new THREE.Vector3(0, BOARD_Y + 0.04, 0),
    );
    this.dust = buildDust(this.quality.dust, this.shared);

    const slab = new THREE.Mesh(new THREE.BoxGeometry(BOARD_SPAN + 0.012, BOARD_Y - TABLE_Y - 0.001, BOARD_SPAN + 0.012), this.materials.polished);
    slab.position.y = (BOARD_Y + TABLE_Y) / 2 - 0.0005;
    slab.castShadow = slab.receiveShadow = true;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_SPAN, BOARD_SPAN).rotateX(-Math.PI / 2), this.materials.board);
    face.position.y = BOARD_Y;
    face.receiveShadow = true;
    this.coordinates = buildCoordinates();
    this.contacts = new ContactShadows(48);
    this.board.add(slab, face, this.coordinates.mesh, this.contacts.mesh, buildTrays(this.materials));
    this.owned.push(this.coordinates, this.proxyMaterial);

    this.memento = new THREE.Mesh(
      new THREE.PlaneGeometry(PICTURE.width * 0.86, PICTURE.height * 0.86),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, color: 0x777777 }),
    );
    this.memento.position.set(0, PICTURE.y, PICTURE.z + 0.034);
    this.memento.renderOrder = 3;
    this.memento.visible = false;

    scene.add(
      room.group,
      buildShelves(this.materials),
      this.furniture.group,
      this.board,
      this.memory.group,
      this.memento,
      this.dust,
      buildFlames(this.furniture.wicks, this.shared, this.clock),
    );

    /* ---- light ---- */
    const moon = new THREE.SpotLight(new THREE.Color().setRGB(0.6, 0.77, 1.0), MOON_POWER, 0, 0.0685, 0.04, 0);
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

    this.hemisphere = new THREE.HemisphereLight(new THREE.Color().setRGB(0.32, 0.47, 0.86), new THREE.Color().setRGB(0.2, 0.17, 0.16), 0.64);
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
    // Always present (intensity 0) so that lighting up never recompiles shaders.
    this.accent = new THREE.PointLight(flame, 0, 3.5, 2);
    scene.add(this.hemisphere, this.candle, this.stand, this.door, this.accent);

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
    this.controls.minPolarAngle = 0.12;
    this.controls.maxPolarAngle = 1.86;
    this.controls.addEventListener("start", () => (this.glide = null));
    this.controls.enabled = !options.attract;

    this.pipeline = new Pipeline(renderer, this.quality, this.shared);
    this.owned.push(this.pipeline);

    /* ---- marks on the board ---- */
    const glow = (r: number, g: number, b: number, opacity: number, additive = true) =>
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(r, g, b),
        transparent: true,
        opacity,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
    const mark = (geometry: THREE.BufferGeometry, material: THREE.MeshBasicMaterial, order: number) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.visible = false;
      mesh.renderOrder = order;
      this.board.add(mesh);
      return mesh;
    };
    const flat = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);
    this.ring = mark(flat(new THREE.RingGeometry(SQ * 0.45, SQ * 0.54, 48)), glow(0.72, 0.86, 1.0, 0.85), 5);
    const dot = flat(new THREE.CircleGeometry(SQ * 0.18, 20));
    const capture = flat(new THREE.RingGeometry(SQ * 0.4, SQ * 0.48, 32));
    for (let i = 0; i < 28; i++) {
      const m = mark(dot, glow(0.62, 0.8, 1.0, 0.55), 5);
      m.userData = { dot, capture };
      this.hintDots.push(m);
    }
    const tile = flat(new THREE.PlaneGeometry(SQ * 0.97, SQ * 0.97));
    for (let i = 0; i < 2; i++) this.lastTiles.push(mark(tile, glow(1.0, 0.72, 0.4, 0.17), 4));
    for (let i = 0; i < 2; i++) this.hintTiles.push(mark(tile, glow(0.3, 1.0, 0.65, 0.35), 4));
    this.checkTile = mark(tile, glow(0.95, 0.08, 0.06, 0.55, false), 6) as BoardScene["checkTile"];
    // A four-pointed ring: the check cue is a shape as well as a colour.
    this.checkRing = mark(flat(new THREE.RingGeometry(SQ * 0.52, SQ * 0.68, 4)), glow(1.0, 0.42, 0.22, 0.9), 7);
    const halo = flat(new THREE.RingGeometry(SQ * 0.5, SQ * 0.6, 48));
    for (let i = 0; i < 2; i++) this.drawRings.push(mark(halo, glow(0.75, 0.85, 1.0, 0.7), 7));

    this.coordinates.mesh.visible = options.coordinates;
    this.resize();
    this.apply(this.view(this.viewMode));
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.last = performance.now();
    this.introAt = this.last;
    this.frameId = requestAnimationFrame(this.tick);
  }

  /* ------------------------------ public surface ------------------------------ */

  /** Supplies the legal-move hints. Hints only: the rules layer still decides. */
  setHintSource(legalFor: (square: string) => string[]): void {
    this.legalFor = legalFor;
  }

  setOptions(next: SceneOptions): void {
    const changed = next.coordinates !== this.options.coordinates;
    this.options = next;
    if (changed) this.coordinates.mesh.visible = next.coordinates;
    this.refreshMarkers();
  }

  setState(next: BoardState): void {
    const sideChanged = next.mySide !== this.state.mySide;
    const first = this.moves === null;
    const previousMoves = this.moves;
    const previousEnd = this.state.end;
    const previous = this.state;
    this.state = next;

    const kind = transitionOf(previousMoves, next.moves);
    const historyChanged = first || kind !== "none";
    if (historyChanged) {
      this.tracked = trackPieces(next.moves);
      this.moves = [...next.moves];
    }
    const pendingChanged = previous.pending?.from !== next.pending?.from || previous.pending?.to !== next.pending?.to;
    if (historyChanged || pendingChanged || previous.movable !== next.movable) this.reconcile(first ? "jump" : kind, first);

    if (sideChanged) {
      this.coordinates.paint(next.mySide);
      if (!this.drag && !this.options.attract) this.look();
    }
    if (next.checkSquare !== previous.checkSquare) this.checkSince = performance.now();
    this.checkTile.visible = this.checkRing.visible = Boolean(next.checkSquare);
    if (next.checkSquare) {
      this.checkTile.position.copy(bySquare(next.checkSquare, BOARD_Y + 0.0034));
      this.checkRing.position.copy(bySquare(next.checkSquare, BOARD_Y + 0.004));
    }
    const place = (tiles: THREE.Mesh[], move: { from: string; to: string } | null, y: number) =>
      tiles.forEach((t, i) => {
        t.visible = move !== null;
        if (move) t.position.copy(bySquare(i === 0 ? move.from : move.to, BOARD_Y + y));
      });
    place(this.lastTiles, next.lastMove, 0.0025);
    place(this.hintTiles, next.hint, 0.003);

    if (next.game !== previous.game) this.cinematicPlayed = false;
    if (next.end) {
      // Cinematics only for a result seen happening, never for one loaded or skipped to.
      const live = !first && !previousEnd && (kind === "forward" || kind === "none");
      if (!previousEnd) this.conclude(next.end, live);
    } else if (previousEnd) this.reopen();

    if (!next.movable) this.clearSelection();
    this.refreshMarkers();
  }

  setViewMode(mode: ViewMode): void {
    if (mode === this.viewMode) return;
    this.viewMode = mode;
    this.look();
  }

  /** Returns the camera to the current preset after free orbiting. */
  recenter(): void {
    this.look();
  }

  setPresence(present: boolean): void {
    this.presence = present;
  }

  setMood(mood: Mood): void {
    this.mood = mood;
  }

  skipIntro(): void {
    this.introAt = -1e9;
  }

  skipCinematic(): void {
    if (this.cinematic) this.finishCinematic();
  }

  /** Screen position of a square, used by automated pointer tests only. */
  projectSquare(square: string): { x: number; y: number } | null {
    if (!/^[a-h][1-8]$/.test(square)) return null;
    const piece = this.pieceAt(square);
    const point = bySquare(square, BOARD_Y + (piece ? piece.height * 0.45 : 0)).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((point.x + 1) / 2) * r.width, y: r.top + ((1 - point.y) / 2) * r.height };
  }

  clearSelection(): void {
    if (this.selected === null) return;
    this.selected = null;
    this.refreshMarkers();
    this.events.onSelect(null);
  }

  dispose(): void {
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
    window.removeEventListener("pointerdown", this.onSkip);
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
    this.kit.dispose();
    for (const g of this.proxyGeometry.values()) g.dispose();
    this.owned.forEach((o) => o.dispose());
    this.baker.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
  }

  /* --------------------------------- pieces ----------------------------------- */

  private materialFor(kind: Kind, colour: "w" | "b"): THREE.Material {
    return colour === "b" ? this.materials.red : kind === "queen" ? this.materials.ivoryQueen : this.materials.ivory;
  }

  private proxyFor(kind: Kind): THREE.BufferGeometry {
    let g = this.proxyGeometry.get(kind);
    if (!g) {
      const { radius, height } = this.kit.metrics(kind);
      g = new THREE.CylinderGeometry(radius * 1.15, radius * 1.3, height * 1.08, 10).translate(0, height * 0.52, 0);
      this.proxyGeometry.set(kind, g);
    }
    return g;
  }

  private createPiece(data: TrackedPiece): LivePiece {
    const kind = KIND[data.type]!;
    const root = new THREE.Group();
    const hinge = new THREE.Group();
    const body = new THREE.Mesh(this.kit.geometry(kind), this.materialFor(kind, data.color));
    body.castShadow = body.receiveShadow = true;
    if (kind === "knight") body.rotation.y = (data.color === "w" ? 1 : -1) * (Math.PI / 2);
    const proxy = new THREE.Mesh(this.proxyFor(kind), this.proxyMaterial);
    proxy.visible = false;
    hinge.add(body);
    root.add(hinge, proxy);
    this.board.add(root);
    const piece: LivePiece = {
      id: data.id,
      kind,
      colour: data.color,
      root,
      hinge,
      body,
      proxy,
      ...this.kit.metrics(kind),
      square: data.square,
      goal: new THREE.Vector3(),
      motion: null,
    };
    proxy.userData.piece = piece;
    this.pieces.set(data.id, piece);
    return piece;
  }

  private setKind(piece: LivePiece, kind: Kind): void {
    if (piece.kind === kind) return;
    piece.kind = kind;
    piece.body.geometry = this.kit.geometry(kind);
    piece.body.material = this.materialFor(kind, piece.colour);
    piece.body.rotation.y = kind === "knight" ? (piece.colour === "w" ? 1 : -1) * (Math.PI / 2) : 0;
    piece.proxy.geometry = this.proxyFor(kind);
    Object.assign(piece, this.kit.metrics(kind));
  }

  private reconcile(kind: ReturnType<typeof transitionOf>, first: boolean): void {
    const tracked = this.tracked!;
    const { pending } = this.state;
    const taken = { w: 0, b: 0 };
    const slots = new Map<string, THREE.Vector3>();
    for (const p of tracked.captured) slots.set(p.id, traySlot(p.color, taken[p.color]++));
    const last = tracked.last;
    const seconds = last ? moveSeconds(last.san, this.options.speed, this.options.calm) : 0.3;
    const justTaken = kind === "forward" && last?.captured ? tracked.captured.at(-1)?.id : null;

    for (const data of tracked.pieces) {
      let piece = this.pieces.get(data.id);
      const fresh = !piece;
      piece ??= this.createPiece(data);
      let square = data.square;
      if (square && pending && square === pending.from) square = pending.to;
      const goal = square ? bySquare(square) : slots.get(data.id)!;
      const scale = data.square ? 1 : TRAY_SCALE;
      const type = KIND[data.type]!;
      piece.square = square;
      if (first || fresh) {
        this.setKind(piece, type);
        piece.goal.copy(goal);
        piece.root.position.copy(goal);
        piece.root.scale.setScalar(scale);
        piece.motion = null;
        continue;
      }
      const retype = piece.kind !== type;
      if (!retype && piece.goal.equals(goal)) continue;
      const moved = piece.goal.distanceTo(goal);
      const mover = kind === "forward" && last && data.square === last.to && data.color === last.color;
      const castlingRook = kind === "forward" && !mover && last?.san.startsWith("O-O") && data.type === "r" && data.color === last.color;
      if (mover) {
        // A dropped piece is already there; only its transformation remains.
        const there = moved < 0.001;
        this.send(piece, goal, there ? 0.3 : seconds, there ? 0 : ARC[LETTER[piece.kind]], scale, true, retype ? type : null);
      } else if (castlingRook) {
        this.send(piece, goal, seconds, 0.22, scale, true);
      } else if (data.id === justTaken) {
        // The victim leaves as the attacker arrives.
        this.send(piece, goal, this.options.calm ? 0.2 : 0.62, 0.24, scale, false);
        piece.motion!.t = -(seconds * 0.6) / piece.motion!.duration;
      } else {
        this.setKind(piece, type);
        // Undo, review and skipped versions: resettle quickly, never a backlog.
        this.send(piece, goal, 0.28, moved > SQ * 1.5 ? 0.16 : 0.01, scale, false);
      }
    }
    for (const [id, piece] of this.pieces) {
      if (tracked.pieces.some((p) => p.id === id)) continue;
      this.board.remove(piece.root);
      this.pieces.delete(id);
    }
    this.shadowsStale = 3;
  }

  private send(piece: LivePiece, goal: THREE.Vector3, duration: number, arc: number, scale = 1, weighty = false, promoteTo: Kind | null = null): void {
    piece.goal.copy(goal);
    piece.motion = {
      from: piece.root.position.clone(),
      to: goal.clone(),
      t: 0,
      duration: this.options.calm ? Math.min(duration, 0.18) : duration,
      arc: this.options.calm ? arc * 0.6 : arc,
      scaleFrom: piece.root.scale.x,
      scaleTo: scale,
      weighty: weighty && !this.options.calm,
      promoteTo,
    };
  }

  private movePieces(dt: number): void {
    let moved = false;
    if (this.drag) {
      this.follow(dt);
      moved = true;
    }
    for (const piece of this.pieces.values()) {
      const m = piece.motion;
      if (!m) continue;
      moved = true;
      m.t = Math.min(1, m.t + dt / Math.max(0.05, m.duration));
      if (m.t < 0) continue;
      const { root } = piece;
      // Anticipation, travel, then a short settle on contact.
      const travel = m.weighty ? clamp01((m.t - 0.08) / (LANDING_AT - 0.08)) : m.t;
      const e = m.weighty ? easeInOut(travel) : easeOut(travel);
      root.position.lerpVectors(m.from, m.to, e);
      root.position.y += Math.sin(Math.PI * e) * m.arc;
      let scale = lerp(m.scaleFrom, m.scaleTo, e);
      let squash = 1;
      if (m.weighty && m.t < 0.08) squash = 1 - 0.035 * Math.sin((Math.PI * m.t) / 0.08);
      if (m.weighty && m.t > LANDING_AT) squash = 1 - 0.05 * Math.sin((Math.PI * (m.t - LANDING_AT)) / (1 - LANDING_AT));
      if (m.promoteTo && m.t > 0.6) {
        this.setKind(piece, m.promoteTo);
        const u = (m.t - 0.6) / 0.4;
        scale *= 0.82 + 0.18 * u + 0.12 * Math.sin(Math.PI * u);
        this.goldAt.set(m.to.x, BOARD_Y + 0.3, m.to.z);
        this.gold = 0.55 * Math.sin(Math.PI * u);
      }
      root.scale.set(scale, scale * squash, scale);
      if (m.t >= 1) {
        root.position.copy(m.to);
        root.scale.setScalar(m.scaleTo);
        if (m.promoteTo) {
          this.setKind(piece, m.promoteTo);
          if (!this.cinematic) this.gold = 0;
        }
        piece.motion = null;
      }
    }
    if (moved) {
      this.contacts.update([...this.pieces.values()].map((p) => ({ position: p.root.position, radius: p.radius * p.root.scale.x })));
      this.shadowsStale = 2;
    }
  }

  private pieceAt(square: string): LivePiece | undefined {
    for (const piece of this.pieces.values()) if (piece.square === square) return piece;
    return undefined;
  }

  /* ------------------------------- end of a game ------------------------------ */

  private kingOf(colour: "w" | "b"): LivePiece {
    return this.pieces.get(colour === "w" ? "we1" : "be8")!;
  }

  private conclude(end: { reason: string; result: string }, live: boolean): void {
    const paint = paintMemento(this.tracked!.chess, end);
    this.memento.material.map?.dispose();
    this.memento.material.map = paint;
    this.memento.material.needsUpdate = true;
    this.memento.visible = true;
    this.memento.material.opacity = live ? 0 : 0.9;

    if (end.result === "1/2-1/2") {
      // A draw is never staged as a mate: both kings simply receive a silver halo.
      (["w", "b"] as const).forEach((colour, i) => {
        const king = this.kingOf(colour);
        this.drawRings[i]!.position.set(king.goal.x, BOARD_Y + 0.0045, king.goal.z);
        this.drawRings[i]!.visible = true;
      });
      return;
    }
    const loser = end.result === "1-0" ? "b" : "w";
    const king = this.kingOf(loser);
    // Tip towards open squares so the crown does not pass through a neighbour.
    const file = fileOf(king.square!);
    const rank = rankOf(king.square!);
    // The first square must be on the board and empty; the second may be the rim.
    const free = (df: number, dr: number) =>
      [1, 2].every((n) => {
        const f = file + df * n;
        const r = rank + dr * n;
        const off = f < 0 || f > 7 || r < 0 || r > 7;
        return off ? n === 2 : !this.pieceAt(`${FILES[f]}${r + 1}`);
      });
    const towards = file < 4 ? 1 : -1;
    const inward = rank < 4 ? 1 : -1;
    const choice = [
      [towards, 0],
      [-towards, 0],
      [0, inward],
      [towards, inward],
      [-towards, inward],
    ].find(([df, dr]) => free(df!, dr!));
    const [df, dr] = choice ?? [towards, 0];
    const dir = new THREE.Vector3(df, 0, -dr!);
    this.fallen = {
      piece: king,
      axis: new THREE.Vector3(dir.z, 0, -dir.x).normalize(),
      pivot: dir.clone().multiplyScalar(king.radius),
      angle: choice ? 1.45 : 0.4,
      amount: 0,
    };
    const seen = this.cinematicPlayed;
    this.cinematicPlayed = true;
    if (!live || seen) return this.tip(1);
    if (!this.options.cinematics || this.options.calm || this.options.attract) return this.tip(1);

    const winner = end.reason === "checkmate" ? this.kingOf(loser === "w" ? "b" : "w") : null;
    const sign = this.state.mySide === "white" ? 1 : -1;
    const at = king.goal.clone();
    const rest: View = { position: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov };
    this.cinematic = {
      start: performance.now(),
      king,
      winner,
      camera: end.reason === "checkmate",
      from: rest,
      close: { position: new THREE.Vector3(at.x * 0.6 + 0.22 * sign, BOARD_Y + 0.62, at.z * 0.6 + 0.95 * sign), target: at.clone().setY(BOARD_Y + 0.07), fov: 40 },
      rest,
    };
    this.glide = null;
    this.controls.enabled = false;
    this.events.onCinematic(true);
  }

  /** Applies the fallen pose. Presentation only: the position itself is unchanged. */
  private tip(amount: number): void {
    const f = this.fallen;
    if (!f) return;
    f.amount = amount;
    const rotation = new THREE.Quaternion().setFromAxisAngle(f.axis, f.angle * amount);
    f.piece.hinge.quaternion.copy(rotation);
    f.piece.hinge.position.copy(f.pivot).sub(f.pivot.clone().applyQuaternion(rotation));
    this.shadowsStale = 2;
  }

  private finishCinematic(): void {
    const c = this.cinematic!;
    this.cinematic = null;
    this.tip(1);
    if (c.camera) this.apply(c.rest);
    this.gold = 0;
    this.memento.material.opacity = 0.9;
    this.controls.enabled = !this.options.attract;
    this.events.onCinematic(false);
  }

  private reopen(): void {
    if (this.cinematic) this.finishCinematic();
    this.tip(0);
    this.fallen = null;
    this.drawRings.forEach((r) => (r.visible = false));
    this.memento.visible = false;
  }

  /** "The Last Light": settle, dim, approach, fall, warm the victor, return. */
  private direct(now: number): number {
    const c = this.cinematic;
    if (!c) return 1;
    const t = (now - c.start) / 1000;
    const dim = 1 - 0.55 * smoothstep(0.35, 0.8, t) * (1 - smoothstep(3.6, 4.5, t));
    if (c.camera) {
      const inward = easeInOut(clamp01((t - 0.8) / 0.7));
      const back = easeInOut(clamp01((t - 3.2) / 1.3));
      const mix = inward * (1 - back);
      this.camera.position.lerpVectors(c.from.position, c.close.position, mix);
      this.controls.target.lerpVectors(c.from.target, c.close.target, mix);
      this.camera.fov = lerp(c.from.fov, c.close.fov, mix);
      this.camera.updateProjectionMatrix();
      this.camera.lookAt(this.controls.target);
    }
    const fall = clamp01((t - 1.5) / 0.7);
    // Accelerate like a falling object, with one small rebound.
    this.tip(fall < 0.85 ? (fall / 0.85) ** 2 : 1 - 0.05 * Math.sin((Math.PI * (fall - 0.85)) / 0.15));
    if (c.winner) {
      this.goldAt.set(c.winner.goal.x, BOARD_Y + 0.45, c.winner.goal.z);
      this.gold = 0.8 * smoothstep(2.2, 3.0, t) * (1 - smoothstep(4.0, 4.5, t));
    }
    this.memento.material.opacity = 0.9 * smoothstep(2.2, 3.4, t);
    if (t >= (c.camera ? 4.5 : 2.4)) this.finishCinematic();
    return dim;
  }

  /* --------------------------------- markers ---------------------------------- */

  private refreshMarkers(): void {
    const selected = this.selected;
    const piece = selected ? this.pieceAt(selected) : undefined;
    const mine = piece && piece.colour === this.state.movable;
    const targets = selected && mine && this.options.markers ? this.legalFor(selected) : [];
    this.ring.visible = Boolean(selected && mine);
    if (selected && mine) this.ring.position.copy(bySquare(selected, BOARD_Y + 0.0026));
    this.hintDots.forEach((dot, i) => {
      const square = targets[i];
      dot.visible = Boolean(square);
      if (!square) return;
      dot.position.copy(bySquare(square, BOARD_Y + 0.0028));
      dot.geometry = this.pieceAt(square) ? (dot.userData.capture as THREE.BufferGeometry) : (dot.userData.dot as THREE.BufferGeometry);
    });
  }

  /* ----------------------------------- hands ---------------------------------- */

  private aim(e: PointerEvent): void {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private pickPiece(): LivePiece | null {
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    const proxies = [...this.pieces.values()].filter((p) => p.square).map((p) => p.proxy);
    const hit = this.rayCaster.intersectObjects(proxies, false)[0];
    return (hit?.object.userData.piece as LivePiece | undefined) ?? null;
  }

  private squareUnderPointer(): string | null {
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    if (!this.rayCaster.ray.intersectPlane(this.boardPlane, this.hit)) return null;
    const file = Math.round(this.hit.x / SQ + 3.5);
    const rank = Math.round(3.5 - this.hit.z / SQ);
    if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
    return `${FILES[file]}${rank + 1}`;
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (this.options.attract) return;
    if (this.cinematic) return this.finishCinematic();
    if (this.drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    this.aim(e);
    const colour = this.state.movable;
    const piece = this.pickPiece();

    if (piece && piece.colour === colour && piece.square) {
      this.controls.enabled = false;
      this.glide = null;
      piece.motion = null;
      piece.root.scale.setScalar(1);
      const at = piece.root.position;
      const point = this.rayCaster.intersectObjects([piece.proxy], false)[0]?.point ?? at;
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
      this.select(piece.square);
      return;
    }

    // Tapping a square with a piece selected is the tap-to-move path.
    const square = this.squareUnderPointer();
    if (square && this.selected && colour && this.legalFor(this.selected).includes(square)) {
      const from = this.selected;
      this.clearSelection();
      this.events.onMoveRequest(from, square);
      return;
    }
    this.clearSelection();
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (this.drag) {
      if (e.pointerId !== this.drag.pointer) return;
      this.aim(e);
      this.drag.travelled = Math.max(this.drag.travelled, Math.hypot(e.clientX - this.drag.startX, e.clientY - this.drag.startY));
      return;
    }
    if (this.options.attract || e.pointerType !== "mouse" || e.buttons) return;
    this.aim(e);
    const piece = this.pickPiece();
    const mine = piece && piece.colour === this.state.movable;
    this.hover = mine ? piece.square : null;
    this.renderer.domElement.style.cursor = mine ? "grab" : this.selected ? "pointer" : "";
  };

  private release(): void {
    const canvas = this.renderer.domElement;
    if (this.drag && canvas.hasPointerCapture(this.drag.pointer)) canvas.releasePointerCapture(this.drag.pointer);
    canvas.style.cursor = "";
    this.drag = null;
    this.controls.enabled = true;
  }

  private readonly onPointerUp = (e: PointerEvent) => {
    if (!this.drag || this.drag.pointer !== e.pointerId) return;
    const { piece, travelled } = this.drag;
    this.release();
    this.aim(e);
    const square = this.squareUnderPointer();
    const from = piece.square!;
    const legal = square !== null && square !== from && this.state.movable !== null && this.legalFor(from).includes(square);
    if (travelled < 6) {
      // A tap: keep the piece selected and let the player choose a square.
      this.send(piece, bySquare(from), 0.2, 0.01);
      this.select(from);
      return;
    }
    if (legal) {
      this.clearSelection();
      this.send(piece, bySquare(square), 0.18, 0.012, 1, true);
      this.events.onMoveRequest(from, square);
      return;
    }
    this.clearSelection();
    this.send(piece, bySquare(from), 0.3, 0.05);
  };

  private readonly onPointerCancel = (e: PointerEvent) => {
    if (this.drag?.pointer !== e.pointerId) return;
    const { piece } = this.drag;
    this.release();
    this.clearSelection();
    this.send(piece, bySquare(piece.square!), 0.25, 0.04);
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (this.options.attract) return this.skipIntro();
    if (e.key !== "Escape") return;
    if (this.cinematic) return this.finishCinematic();
    if (this.drag) {
      const { piece } = this.drag;
      this.release();
      this.send(piece, bySquare(piece.square!), 0.25, 0.04);
    }
    this.clearSelection();
  };

  private readonly onSkip = () => this.skipIntro();

  private readonly onVisibility = () => {
    cancelAnimationFrame(this.frameId);
    if (document.hidden || this.closed) return;
    this.last = performance.now();
    this.shadowsStale = 3;
    this.frameId = requestAnimationFrame(this.tick);
  };

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    cancelAnimationFrame(this.frameId);
    if (this.cinematic) this.finishCinematic();
    if (!this.closed) this.events.onLost();
  };

  private select(square: string): void {
    this.selected = square;
    this.refreshMarkers();
    this.events.onSelect(square);
  }

  private follow(dt: number): void {
    const { drag } = this;
    if (!drag) return;
    const at = drag.piece.root.position;
    this.grabPlane.constant = -(at.y + drag.grip);
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    const ray = this.rayCaster.ray;
    if (ray.direction.y < -0.015 && ray.intersectPlane(this.grabPlane, this.hit)) {
      this.reach.set(this.hit.x + drag.offset.x, this.hit.z + drag.offset.y);
      const far = this.reach.length();
      if (far > 0.83) this.reach.multiplyScalar(0.83 / far);
    }
    let snap: THREE.Vector3 | null = null;
    let best = SQ * 0.6;
    for (const square of this.legalFor(drag.piece.square!)) {
      const p = bySquare(square);
      const d = Math.hypot(this.reach.x - p.x, this.reach.y - p.z);
      if (d < best) {
        best = d;
        snap = p;
      }
    }
    const to = snap ?? new THREE.Vector3(THREE.MathUtils.clamp(this.reach.x, -0.62, 0.62), BOARD_Y, THREE.MathUtils.clamp(this.reach.y, -0.62, 0.62));
    // Follows the pointer closely: dragging must feel immediate.
    at.x = damp(at.x, to.x, 38, dt);
    at.z = damp(at.z, to.z, 38, dt);
    at.y = damp(at.y, BOARD_Y + (snap ? 0.03 : 0.06), 16, dt);
  }

  /* ----------------------------------- eye ------------------------------------ */

  private view(name: ViewMode): View {
    const sign = this.state.mySide === "white" ? 1 : -1;
    const aspect = this.camera.aspect;
    const wide = smoothstep(0.55, 1.55, aspect);
    if (name === "board") {
      const fov = 38;
      const half = BOARD_SPAN * 0.62;
      const tan = Math.tan(THREE.MathUtils.degToRad(fov / 2));
      const distance = Math.min(5.2, Math.max(half / tan, half / (tan * Math.max(aspect, 0.4))) * 1.22);
      const target = new THREE.Vector3(0, BOARD_Y, sign * 0.02);
      const dir = new THREE.Vector3(0, 0.93, sign * 0.37).normalize();
      return { position: target.clone().addScaledVector(dir, distance), target, fov };
    }
    if (name === "player") {
      // Seated at the table: lower, closer, the opponent's chair ahead.
      const fov = 46;
      const tan = Math.tan(THREE.MathUtils.degToRad(fov / 2));
      const distance = THREE.MathUtils.clamp((BOARD_SPAN * 0.57) / (tan * Math.min(aspect, 1.25)), 1.55, 4.4);
      const target = new THREE.Vector3(0, BOARD_Y, sign * 0.06);
      const dir = new THREE.Vector3(0, 0.68, sign * 0.73).normalize();
      return { position: target.clone().addScaledVector(dir, distance), target, fov };
    }
    return {
      position: new THREE.Vector3(0.58 * sign, lerp(2.72, 2.34, wide), 3.1 * sign),
      target: new THREE.Vector3(0, lerp(1.0, 0.94, wide), -0.16 * sign),
      fov: lerp(58, 51, wide),
    };
  }

  /** Menu direction: windows and candles first, then the table, then a slow drift. */
  private attractView(now: number): View {
    const t = this.options.calm ? 60 : (now - this.introAt) / 1000;
    const narrow = this.camera.aspect < 0.9;
    const orbit = 0.62 + (this.options.calm ? 0 : 0.16 * Math.sin(this.shared.time.value * 0.06));
    const mood = this.mood === "computer" || this.mood === "local" ? 0.82 : 1;
    const radius = (narrow ? 3.1 : 2.25) * mood;
    const end: View = {
      position: new THREE.Vector3(Math.sin(orbit) * radius, narrow ? 2.5 : 1.82, Math.cos(orbit) * radius),
      target: new THREE.Vector3(0, 0.86, 0),
      fov: narrow ? 52 : 44,
    };
    if (this.mood === "puzzle") {
      end.position.set(0.5, 1.9, 2.4);
      end.target.set(0, 1.7, -2.2);
    }
    const window_: View = { position: new THREE.Vector3(0.4, 2.3, 2.2), target: new THREE.Vector3(-4.6, 2.5, -0.6), fov: 50 };
    const passing: View = { position: new THREE.Vector3(-1.7, 1.55, 2.0), target: new THREE.Vector3(0.6, 1.1, -2.2), fov: 48 };
    const mix = (a: View, b: View, k: number): View => ({
      position: a.position.clone().lerp(b.position, k),
      target: a.target.clone().lerp(b.target, k),
      fov: lerp(a.fov, b.fov, k),
    });
    if (t < 3.2) return mix(window_, passing, easeInOut(clamp01(t / 3.2)));
    return mix(passing, end, easeInOut(clamp01((t - 3.2) / 4.6)));
  }

  private apply(view: View): void {
    this.camera.position.copy(view.position);
    this.controls.target.copy(view.target);
    this.camera.fov = view.fov;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** Slides to the current view. Never changes the board, the turn or the side. */
  private look(): void {
    if (this.options.attract) return;
    const to = this.view(this.viewMode);
    if (this.options.calm) return this.apply(to);
    this.glide = {
      from: { position: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov },
      to,
      t: 0,
      duration: 1.25,
    };
  }

  private moveEye(dt: number, now: number): void {
    const { glide, camera, controls } = this;
    if (this.options.attract) {
      const to = this.attractView(now);
      const k = this.options.calm || !this.opened ? 1 : 1 - Math.exp(-dt * 2.6);
      camera.position.lerp(to.position, k);
      controls.target.lerp(to.target, k);
      camera.fov = lerp(camera.fov, to.fov, k);
      camera.updateProjectionMatrix();
      camera.lookAt(controls.target);
      camera.updateMatrixWorld();
      return;
    }
    if (this.cinematic?.camera) {
      camera.updateMatrixWorld();
      return;
    }
    if (glide) {
      glide.t = Math.min(1, glide.t + dt / glide.duration);
      const e = easeInOut(glide.t);
      camera.position.lerpVectors(glide.from.position, glide.to.position, e);
      controls.target.lerpVectors(glide.from.target, glide.to.target, e);
      camera.fov = lerp(glide.from.fov, glide.to.fov, e);
      camera.updateProjectionMatrix();
      if (glide.t >= 1) this.glide = null;
    }
    controls.update(Math.min(dt, 0.1));
    camera.position.clamp(ROOM_MIN, ROOM_MAX);
    // Never dip into the table top or its pieces.
    if (Math.hypot(camera.position.x, camera.position.z) < 1.15) camera.position.y = Math.max(camera.position.y, 1.14);
    controls.target.set(
      THREE.MathUtils.clamp(controls.target.x, -1.2, 1.2),
      THREE.MathUtils.clamp(controls.target.y, 0.55, 1.6),
      THREE.MathUtils.clamp(controls.target.z, -1.2, 1.2),
    );
    camera.updateMatrixWorld();
  }

  private resize(): void {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    const bw = Math.max(2, Math.round(w * this.scale));
    const bh = Math.max(2, Math.round(h * this.scale));
    this.renderer.setSize(bw, bh, false);
    this.pipeline.resize(bw, bh);
    const before = this.camera.aspect;
    this.camera.aspect = w / h;
    // Behind the menu, the table sits beside the words (or above them on phones).
    if (this.options.attract) {
      if (w / h > 1.1) this.camera.setViewOffset(w, h, -w * 0.17, 0, w, h);
      else this.camera.setViewOffset(w, h, 0, h * 0.2, w, h);
    }
    this.camera.updateProjectionMatrix();
    if (Math.abs(before - this.camera.aspect) > 0.1 && this.opened && !this.drag) this.look();
  }

  /* ---------------------------------- frame ----------------------------------- */

  private lightRoom(dt: number, dim: number): void {
    const t = this.shared.time.value;
    const waver = (seed: number) =>
      1 + 0.06 * Math.sin(t * 7.1 + seed) * Math.sin(t * 3.3 + seed * 2.3) + 0.035 * Math.sin(t * 12.7 + seed * 1.9);
    // Slow cloud across the moon.
    const cloud = 0.93 + 0.08 * Math.sin(t * 0.17) + 0.04 * Math.sin(t * 0.41 + 1.2);
    this.moon.intensity = MOON_POWER * cloud * dim;
    this.pipeline.look.moon.value = cloud * dim;
    this.hemisphere.intensity = 0.64 * dim;
    this.candle.intensity = 0.42 * waver(0);
    this.stand.intensity = 3.2 * waver(2.1) * dim;
    this.door.intensity = 4.2 * waver(4.4) * dim;
    this.scene.environmentIntensity = 0.62 * (0.4 + 0.6 * dim);
    this.pipeline.look.exposure.value = 1.16;
    this.pipeline.look.bloom.value = 0.085;

    const sign = this.state.mySide === "white" ? 1 : -1;
    this.presenceGlow = damp(this.presenceGlow, this.presence ? 1 : 0, 1.4, dt);
    this.moodGlow.chair = damp(this.moodGlow.chair, this.mood === "friend" || this.mood === "computer" ? 1 : 0, 3, dt);
    this.moodGlow.frame = damp(this.moodGlow.frame, this.mood === "puzzle" ? 1 : 0, 3, dt);
    const seat = (0.55 * this.presenceGlow + 1.3 * this.moodGlow.chair) * waver(1.3);
    const frame = 2.2 * this.moodGlow.frame;
    if (this.gold > 0.01) {
      this.accent.position.copy(this.goldAt);
      this.accent.intensity = this.gold;
    } else if (frame > seat) {
      this.accent.position.set(0, PICTURE.y, PICTURE.z + 0.7);
      this.accent.intensity = frame;
    } else {
      this.accent.position.set(0, 1.55, -1.05 * sign);
      this.accent.intensity = seat;
    }

    const eye = this.camera.position;
    const away = Math.max(1.2, eye.z - PICTURE.z);
    this.memory.picture.uniforms.uParallax.value.set(
      THREE.MathUtils.clamp(eye.x / away, -1, 1) * 0.045,
      THREE.MathUtils.clamp((eye.y - PICTURE.y) / away, -1, 1) * 0.04,
    );
    this.furniture.spheres.rotation.y = this.options.calm ? 0 : t * 0.09;

    if (this.hover !== null) {
      const piece = this.pieceAt(this.hover);
      if (piece && !piece.motion && piece !== this.drag?.piece) piece.root.position.y = damp(piece.root.position.y, BOARD_Y + 0.008, 16, dt);
    }
    for (const piece of this.pieces.values()) {
      if (piece.square && !piece.motion && piece !== this.drag?.piece && piece.square !== this.hover && piece.root.position.y !== piece.goal.y) {
        piece.root.position.y = damp(piece.root.position.y, piece.goal.y, 16, dt);
      }
    }
    if (this.ring.visible) this.ring.scale.setScalar(this.options.calm ? 1 : 1 + 0.03 * Math.sin(t * 2.2));
    if (this.checkRing.visible) {
      const since = (performance.now() - this.checkSince) / 1000;
      const pulse = this.options.calm || since > 1.8 ? 0 : Math.abs(Math.sin(since * 5.2)) * (1 - since / 1.8);
      this.checkRing.scale.setScalar(1 + 0.3 * pulse);
      this.checkTile.material.opacity = 0.5 + 0.25 * pulse;
    }
  }

  /** Lowers or restores the render scale, with hysteresis so it never oscillates. */
  private pace(raw: number): void {
    if (this.options.quality !== "auto" || raw > 1) return;
    this.paceSum += raw;
    if (++this.paceCount < 90) return;
    const average = this.paceSum / this.paceCount;
    this.paceSum = this.paceCount = 0;
    const budget = this.options.lowPower ? 0.045 : 0.024;
    let next = this.scale;
    if (average > budget) {
      next = Math.max(this.quality.minScale, this.scale - 0.15);
      this.paceFast = 0;
    } else if (average < 0.0175 && ++this.paceFast >= 3) {
      next = Math.min(this.quality.maxScale, this.scale + 0.1);
      this.paceFast = 0;
    }
    if (next !== this.scale) {
      this.scale = next;
      this.resize();
    }
  }

  private readonly tick = (now: number) => {
    if (this.closed) return;
    this.frameId = requestAnimationFrame(this.tick);
    // Battery saving: half rate.
    if (this.options.lowPower && this.opened && now - this.last < 31) return;
    const raw = Math.max(0.0005, (now - this.last) / 1000);
    this.last = now;
    const dt = Math.min(raw, 0.5);
    this.age += dt;
    this.shared.time.value += this.options.calm ? dt * 0.25 : dt;

    const dim = this.direct(now);
    this.movePieces(dt);
    this.moveEye(Math.min(raw, 2.5), now);
    this.lightRoom(dt, dim);
    this.pace(raw);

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
      this.last = this.introAt = performance.now();
      this.contacts.update([...this.pieces.values()].map((p) => ({ position: p.root.position, radius: p.radius * p.root.scale.x })));
      this.events.onReady();
    }
  };
}
