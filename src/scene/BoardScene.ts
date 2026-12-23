import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { bakeReflections, buildDust, buildFlames } from "./atmosphere";
import { createPieceKit, type Kind, type PieceKit } from "./chess";
import {
  BOARD_SPAN,
  BOARD_Y,
  MOONLIGHT,
  PICTURE,
  SQ,
  WINDOW,
  squareToWorld,
  type Quality,
  type Shared,
} from "./config";
import { buildFurniture, type Furniture } from "./furniture";
import { judgeHardware } from "./LibraryScene";
import { createMaterials, type Materials } from "./materials";
import { buildMemory, type Memory } from "./memory";
import { Pipeline } from "./post";
import { buildRoom, printMoonCookie } from "./room";
import { buildShelves } from "./shelves";
import { SurfaceBaker } from "./textures";
import { clamp01, damp, easeInOut, easeOut, lerp, smoothstep } from "./util";

/**
 * The multiplayer board inside the same moonlit library.
 *
 * Everything here is presentation. The server owns the position; this class
 * only receives authoritative FEN snapshots and reconciles the 3D pieces with
 * them. A rejected move therefore animates straight back, and a reconnect
 * simply re-synchronises the scene.
 */

export type PlayerSide = "white" | "black";
export type ViewMode = "library" | "board";

export interface BoardEvents {
  onReady(): void;
  onLost(): void;
  /** The player finished a gesture on one of their own pieces. */
  onMoveRequest(from: string, to: string): void;
  onSelect(square: string | null): void;
}

export interface BoardState {
  fen: string;
  mySide: PlayerSide;
  /** True only while the game is active, it is my turn and I am connected. */
  movable: boolean;
  checkSquare: string | null;
}

interface Target {
  square: string;
  kind: Kind;
  colour: "w" | "b";
}

interface LivePiece {
  id: number;
  kind: Kind;
  colour: "w" | "b";
  root: THREE.Group;
  body: THREE.Mesh;
  proxy: THREE.Mesh;
  height: number;
  radius: number;
  square: string;
  /** Motion tween: `t` reaches 1 when the piece is at rest. */
  from: THREE.Vector3;
  to: THREE.Vector3;
  t: number;
  duration: number;
  arc: number;
  scaleFrom: number;
  scaleTo: number;
  fade: "none" | "taking" | "appearing";
  fadeT: number;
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
}

const FILES = "abcdefgh";
const ROOM_MIN = new THREE.Vector3(-4.4, 0.55, -4.35);
const ROOM_MAX = new THREE.Vector3(4.4, 5.4, 4.6);
const MOVE_SECONDS = 0.38;

const KIND_OF_FEN: Record<string, Kind> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};

function squareName(file: number, rank: number): string {
  return `${FILES[file]}${rank + 1}`;
}

function fileOf(square: string): number {
  return FILES.indexOf(square[0]!);
}

function rankOf(square: string): number {
  return Number(square[1]) - 1;
}

function bySquare(square: string, y = BOARD_Y): THREE.Vector3 {
  return squareToWorld(fileOf(square), rankOf(square), y);
}

/** Reads placement out of a FEN. The engine stays on the server; this is display only. */
export function parseFen(fen: string): Target[] {
  const rows = fen.split(" ")[0]!.split("/");
  const targets: Target[] = [];
  for (let r = 0; r < 8; r++) {
    const row = rows[r];
    if (!row) continue;
    let file = 0;
    for (const ch of row) {
      if (ch >= "1" && ch <= "8") {
        file += Number(ch);
        continue;
      }
      const kind = KIND_OF_FEN[ch.toLowerCase()];
      if (kind) {
        targets.push({ square: squareName(file, 7 - r), kind, colour: ch === ch.toUpperCase() ? "w" : "b" });
      }
      file++;
    }
  }
  return targets;
}

/**
 * Software rasterisers (SwiftShader, llvmpipe) can draw this room, but not at the
 * budget the shared quality ladder allows. The multiplayer scene drops its
 * shadow, cookie and surface resolution on those renderers; the puzzle keeps its
 * own settings untouched.
 */
function tuneForSoftware(quality: Quality, renderer: THREE.WebGLRenderer): Quality {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  if (!/swiftshader|llvmpipe|software|basic render/i.test(name)) return quality;
  return {
    ...quality,
    maxScale: Math.min(quality.maxScale, 0.7),
    minScale: Math.min(quality.minScale, 0.4),
    samples: 0,
    shadowSize: 1024,
    cookieSize: 1024,
    candleShadow: false,
    dust: 300,
    surfaceSize: 256,
  };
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
  private readonly markers = new THREE.Group();
  private readonly checkTile = new THREE.Mesh(
    new THREE.PlaneGeometry(SQ * 0.96, SQ * 0.96).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xff3535, transparent: true, opacity: 0.55, depthWrite: false }),
  );
  private readonly proxyGeometry = new Map<Kind, THREE.BufferGeometry>();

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

  private readonly rayCaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -BOARD_Y);
  private readonly grabPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hit = new THREE.Vector3();
  private readonly reach = new THREE.Vector2();

  private pieces: LivePiece[] = [];
  private nextId = 1;
  private state: BoardState = { fen: "8/8/8/8/8/8/8/8 w - - 0 1", mySide: "white", movable: false, checkSquare: null };
  private legalFor: (square: string) => string[] = () => [];

  private drag: { piece: LivePiece; pointer: number; grip: number; offset: THREE.Vector2; startX: number; startY: number; travelled: number } | null = null;
  private selected: string | null = null;
  private hover: string | null = null;
  private viewMode: ViewMode = "library";
  private glide: Glide | null = null;

  private readonly ring: THREE.Mesh;
  private readonly hintDots: THREE.Mesh[] = [];
  private readonly tileMarks: THREE.Mesh[] = [];
  private readonly calm: boolean;
  private readonly observer: ResizeObserver;
  private frameId = 0;
  private last = 0;
  private age = 0;
  private scale: number;
  private shadowsStale = 4;
  private opened = false;
  private closed = false;

  static async open(host: HTMLElement, events: BoardEvents, isWanted: () => boolean): Promise<BoardScene | null> {
    const fonts = Promise.race([
      document.fonts.load('40px "IM Fell DW Pica"'),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => undefined);
    const [picture, depth] = await Promise.all([
      loadImage("/assets/memory.webp"),
      loadImage("/assets/memory-depth.webp"),
      fonts,
    ]);
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
    return isWanted() ? new BoardScene(host, events, picture, depth) : null;
  }

  private constructor(
    private readonly host: HTMLElement,
    private readonly events: BoardEvents,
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
    this.quality = tuneForSoftware(judgeHardware(renderer), renderer);
    this.scale = this.quality.maxScale;

    const canvas = renderer.domElement;
    canvas.style.cssText = "display:block;width:100%;height:100%;outline:none;touch-action:none";
    canvas.addEventListener("pointerdown", this.onPointerDown, { capture: true });
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerCancel);
    canvas.addEventListener("webglcontextlost", this.onContextLost);
    window.addEventListener("keydown", this.onKeyDown);
    document.addEventListener("visibilitychange", this.onVisibility);
    host.appendChild(canvas);

    /* ---- the library, exactly as the puzzle builds it ---- */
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

    this.buildBoard();
    scene.add(
      room.group,
      buildShelves(this.materials),
      this.furniture.group,
      this.board,
      this.memory.group,
      this.dust,
      buildFlames(this.furniture.wicks, this.shared, this.clock),
    );

    /* ---- light ---- */
    const moon = new THREE.SpotLight(new THREE.Color().setRGB(0.6, 0.77, 1.0), 6.4, 0, 0.0685, 0.04, 0);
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

    this.hemisphere = new THREE.HemisphereLight(
      new THREE.Color().setRGB(0.32, 0.47, 0.86),
      new THREE.Color().setRGB(0.2, 0.17, 0.16),
      0.62,
    );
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
    scene.add(this.hemisphere, this.candle, this.stand, this.door);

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

    this.pipeline = new Pipeline(renderer, this.quality, this.shared);
    this.owned.push(this.pipeline);

    // Selection ring, legal-move dots and the two last-move tiles.
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(SQ * 1.02, SQ * 1.16, 48).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color().setRGB(0.72, 0.86, 1.0),
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.ring.visible = false;
    this.ring.renderOrder = 5;
    this.markers.add(this.ring);
    const dotGeometry = new THREE.CircleGeometry(SQ * 0.2, 20).rotateX(-Math.PI / 2);
    for (let i = 0; i < 28; i++) {
      const dot = new THREE.Mesh(
        dotGeometry,
        new THREE.MeshBasicMaterial({
          color: new THREE.Color().setRGB(0.62, 0.8, 1.0),
          transparent: true,
          opacity: 0.5,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      dot.visible = false;
      dot.renderOrder = 5;
      this.hintDots.push(dot);
      this.markers.add(dot);
    }
    const tileGeometry = new THREE.PlaneGeometry(SQ * 0.98, SQ * 0.98).rotateX(-Math.PI / 2);
    for (let i = 0; i < 2; i++) {
      const tile = new THREE.Mesh(
        tileGeometry,
        new THREE.MeshBasicMaterial({
          color: new THREE.Color().setRGB(1.0, 0.72, 0.4),
          transparent: true,
          opacity: 0.16,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      tile.visible = false;
      tile.renderOrder = 4;
      this.tileMarks.push(tile);
      this.markers.add(tile);
    }
    this.checkTile.visible = false;
    this.checkTile.renderOrder = 6;
    this.markers.add(this.checkTile);
    this.board.add(this.markers);

    this.resize();
    this.apply(this.view("library"));
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.last = performance.now();
    this.frameId = requestAnimationFrame(this.tick);
  }

  /* ------------------------------ public surface ------------------------------ */

  /** Supplies the legal-move hints. Hints only: the server still decides. */
  setHintSource(legalFor: (square: string) => string[]): void {
    this.legalFor = legalFor;
  }

  setState(next: BoardState): void {
    const changed = next.fen !== this.state.fen;
    const sideChanged = next.mySide !== this.state.mySide;
    this.state = { ...next };
    this.checkTile.visible = Boolean(next.checkSquare);
    if (next.checkSquare) this.checkTile.position.copy(bySquare(next.checkSquare, BOARD_Y + 0.0034));
    if (changed) this.reconcile();
    if (sideChanged && !this.drag) this.look();
    if (!next.movable) this.clearSelection();
    this.refreshMarkers();
  }

  setViewMode(mode: ViewMode): void {
    if (mode === this.viewMode) return;
    this.viewMode = mode;
    this.look();
  }

  getViewMode(): ViewMode {
    return this.viewMode;
  }

  /**
   * Screen position of a square, used by the automated pointer tests and by
   * nothing else. It reads the camera and adds no behaviour of its own.
   */
  projectSquare(square: string): { x: number; y: number } | null {
    if (!/^[a-h][1-8]$/.test(square)) return null;
    const piece = this.pieceAt(square);
    const lift = piece ? piece.height * 0.45 : 0;
    const point = bySquare(square, BOARD_Y + lift).project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + ((point.x + 1) / 2) * r.width, y: r.top + ((1 - point.y) / 2) * r.height };
  }

  /** Tells the scene which squares the last accepted move touched. */
  setLastMove(from: string | null, to: string | null): void {
    const [a, b] = this.tileMarks;
    [a, b].forEach((tile, i) => {
      const square = i === 0 ? from : to;
      if (!tile) return;
      if (!square) {
        tile.visible = false;
        return;
      }
      const p = bySquare(square, BOARD_Y + 0.0025);
      tile.position.copy(p);
      tile.visible = true;
    });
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

  /* --------------------------------- the board -------------------------------- */

  private buildBoard(): void {
    const slab = new THREE.Mesh(
      new THREE.BoxGeometry(BOARD_SPAN + 0.012, BOARD_Y - 0.78 - 0.001, BOARD_SPAN + 0.012),
      this.materials.polished,
    );
    slab.position.y = (BOARD_Y + 0.78) / 2 - 0.0005;
    slab.castShadow = slab.receiveShadow = true;
    const face = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_SPAN, BOARD_SPAN).rotateX(-Math.PI / 2), this.materials.board);
    face.position.y = BOARD_Y;
    face.receiveShadow = true;
    this.board.add(slab, face);
  }

  private proxyFor(kind: Kind, radius: number, height: number): THREE.BufferGeometry {
    let g = this.proxyGeometry.get(kind);
    if (!g) {
      g = new THREE.CylinderGeometry(radius * 1.15, radius * 1.3, height * 1.08, 10).translate(0, height * 0.52, 0);
      this.proxyGeometry.set(kind, g);
    }
    return g;
  }

  private createPiece(kind: Kind, colour: "w" | "b", square: string, appear: boolean): LivePiece {
    const metrics = this.kit.metrics(kind);
    const root = new THREE.Group();
    const material = colour === "w" ? (kind === "queen" ? this.materials.ivoryQueen : this.materials.ivory) : this.materials.red;
    const body = new THREE.Mesh(this.kit.geometry(kind), material);
    body.castShadow = body.receiveShadow = true;
    if (kind === "knight") body.rotation.y = (colour === "w" ? 1 : -1) * (Math.PI / 2);
    const proxy = new THREE.Mesh(this.proxyFor(kind, metrics.radius, metrics.height), new THREE.MeshBasicMaterial());
    proxy.visible = false;
    root.add(body, proxy);
    const at = bySquare(square);
    root.position.copy(at);
    if (appear) {
      root.position.y = BOARD_Y + 0.16;
      root.scale.setScalar(0.72);
    }
    this.board.add(root);
    const piece: LivePiece = {
      id: this.nextId++,
      kind,
      colour,
      root,
      body,
      proxy,
      height: metrics.height,
      radius: metrics.radius,
      square,
      from: root.position.clone(),
      to: at.clone(),
      t: appear ? 0 : 1,
      duration: appear ? 0.45 : MOVE_SECONDS,
      arc: appear ? 0 : 0.055,
      scaleFrom: appear ? 0.72 : 1,
      scaleTo: 1,
      fade: appear ? "appearing" : "none",
      fadeT: appear ? 0 : 1,
    };
    proxy.userData.piece = piece;
    this.pieces.push(piece);
    return piece;
  }

  /**
   * Reconciles the 3D pieces with the authoritative FEN.
   *
   * Matching is by (kind, colour, nearest square), which handles ordinary
   * moves, captures, castling both rook and king, en passant, promotion and a
   * full snapshot after a reconnect without needing the move list.
   */
  private reconcile(): void {
    const targets = parseFen(this.state.fen);
    const live = this.pieces.filter((p) => p.fade !== "taking");
    const pairs: { piece: LivePiece; target: Target; distance: number }[] = [];
    for (const piece of live) {
      for (const target of targets) {
        if (target.kind !== piece.kind || target.colour !== piece.colour) continue;
        const a = bySquare(target.square);
        const b = piece.to;
        pairs.push({ piece, target, distance: Math.hypot(a.x - b.x, a.z - b.z) });
      }
    }
    pairs.sort((x, y) => x.distance - y.distance);
    const usedPieces = new Set<number>();
    const usedTargets = new Set<string>();
    for (const pair of pairs) {
      if (usedPieces.has(pair.piece.id) || usedTargets.has(pair.target.square)) continue;
      usedPieces.add(pair.piece.id);
      usedTargets.add(pair.target.square);
      if (pair.piece.square !== pair.target.square) this.send(pair.piece, pair.target.square, MOVE_SECONDS, 0.055);
    }

    // Pieces that were captured: lift them off the board and let them go.
    for (const piece of live) {
      if (usedPieces.has(piece.id)) continue;
      piece.fade = "taking";
      piece.fadeT = 0;
      piece.from.copy(piece.root.position);
      piece.to.copy(piece.root.position).setY(piece.root.position.y + 0.2);
      piece.t = 0;
      piece.duration = 0.34;
      piece.arc = 0;
      piece.scaleFrom = 1;
      piece.scaleTo = 0.05;
    }

    // Squares that still have no piece: promotions reuse the pawn that arrived.
    const leftovers = live.filter((p) => !usedPieces.has(p.id));
    for (const target of targets) {
      if (usedTargets.has(target.square)) continue;
      const at = bySquare(target.square);
      let best: LivePiece | null = null;
      let bestDistance = Infinity;
      for (const piece of leftovers) {
        if (piece.colour !== target.colour) continue;
        const d = Math.hypot(piece.to.x - at.x, piece.to.z - at.z);
        if (d < bestDistance) {
          best = piece;
          bestDistance = d;
        }
      }
      if (best && bestDistance < SQ * 2.6) {
        leftovers.splice(leftovers.indexOf(best), 1);
        this.promote(best, target.kind);
        this.send(best, target.square, MOVE_SECONDS, 0.055);
        usedTargets.add(target.square);
      }
    }
    for (const target of targets) {
      if (usedTargets.has(target.square)) continue;
      usedTargets.add(target.square);
      this.createPiece(target.kind, target.colour, target.square, true);
    }
    this.shadowsStale = 3;
  }

  /** Swaps the mesh of a pawn that has just promoted. */
  private promote(piece: LivePiece, kind: Kind): void {
    if (piece.kind === kind) return;
    const metrics = this.kit.metrics(kind);
    piece.kind = kind;
    piece.body.geometry = this.kit.geometry(kind);
    piece.body.material =
      piece.colour === "w" ? (kind === "queen" ? this.materials.ivoryQueen : this.materials.ivory) : this.materials.red;
    piece.proxy.geometry = this.proxyFor(kind, metrics.radius, metrics.height);
    piece.height = metrics.height;
    piece.radius = metrics.radius;
  }

  private send(piece: LivePiece, square: string, duration: number, arc: number): void {
    piece.square = square;
    piece.from.copy(piece.root.position);
    piece.to.copy(bySquare(square));
    piece.t = 0;
    piece.duration = this.calm ? Math.min(duration, 0.16) : duration;
    piece.arc = arc;
    piece.scaleFrom = piece.root.scale.x;
    piece.scaleTo = 1;
    piece.fade = "none";
    piece.fadeT = 1;
  }

  private pieceAt(square: string): LivePiece | undefined {
    return this.pieces.find((p) => p.square === square && p.fade !== "taking");
  }

  /* --------------------------------- markers ---------------------------------- */

  private refreshMarkers(): void {
    const selected = this.selected;
    const piece = selected ? this.pieceAt(selected) : undefined;
    const mine = piece && piece.colour === (this.state.mySide === "white" ? "w" : "b");
    const targets = selected && mine && this.state.movable ? this.legalFor(selected) : [];
    if (this.ring) {
      if (selected && mine) {
        this.ring.position.copy(bySquare(selected, BOARD_Y + 0.0026));
        this.ring.visible = true;
      } else {
        this.ring.visible = false;
      }
    }
    this.hintDots.forEach((dot, i) => {
      const square = targets[i];
      if (!square) {
        dot.visible = false;
        return;
      }
      dot.position.copy(bySquare(square, BOARD_Y + 0.0028));
      const occupied = this.pieceAt(square) !== undefined;
      dot.scale.setScalar(occupied ? 1.7 : 1);
      dot.visible = true;
    });
  }

  /* ----------------------------------- hands ---------------------------------- */

  private aim(e: PointerEvent): void {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  private pickPiece(): LivePiece | null {
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    const hits = this.rayCaster.intersectObjects(
      this.pieces.filter((p) => p.fade !== "taking").map((p) => p.proxy),
      false,
    );
    for (const hit of hits) {
      const piece = hit.object.userData.piece as LivePiece | undefined;
      if (piece) return piece;
    }
    return null;
  }

  private squareUnderPointer(): string | null {
    this.rayCaster.setFromCamera(this.pointer, this.camera);
    if (!this.rayCaster.ray.intersectPlane(this.boardPlane, this.hit)) return null;
    const file = Math.round(this.hit.x / SQ + 3.5);
    const rank = Math.round(3.5 - this.hit.z / SQ);
    if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
    return squareName(file, rank);
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (this.drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    this.aim(e);
    const colour = this.state.mySide === "white" ? "w" : "b";
    const piece = this.pickPiece();

    if (piece && piece.fade !== "taking") {
      if (piece.colour === colour && this.state.movable) {
        this.controls.enabled = false;
        this.glide = null;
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
      // Someone else's piece (or not my turn): no gesture, but clear my selection.
      this.clearSelection();
      return;
    }

    // Clicking a square with a piece selected is the tap-to-move path.
    const square = this.squareUnderPointer();
    if (square && this.selected && this.state.movable) {
      const targets = this.legalFor(this.selected);
      if (targets.includes(square)) {
        const from = this.selected;
        this.clearSelection();
        this.events.onMoveRequest(from, square);
        return;
      }
    }
    if (square !== null || !piece) this.clearSelection();
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    if (this.drag) {
      if (e.pointerId !== this.drag.pointer) return;
      this.aim(e);
      this.drag.travelled = Math.max(
        this.drag.travelled,
        Math.hypot(e.clientX - this.drag.startX, e.clientY - this.drag.startY),
      );
      return;
    }
    if (e.pointerType !== "mouse" || e.buttons) return;
    this.aim(e);
    const piece = this.pickPiece();
    const colour = this.state.mySide === "white" ? "w" : "b";
    const mine = piece && piece.colour === colour && this.state.movable;
    this.hover = mine && piece ? piece.square : null;
    this.renderer.domElement.style.cursor = mine ? "grab" : this.selected ? "pointer" : "";
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    if (!this.drag || this.drag.pointer !== e.pointerId) return;
    const { piece } = this.drag;
    const travelled = this.drag.travelled;
    const canvas = this.renderer.domElement;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = "";
    this.drag = null;
    this.controls.enabled = true;
    this.aim(e);

    const square = this.squareUnderPointer();
    const from = piece.square;
    if (travelled < 6) {
      // A tap: keep the piece selected and let the player choose a square.
      this.send(piece, from, 0.24, 0.02);
      this.select(from);
      return;
    }
    if (square && square !== from && this.state.movable && this.legalFor(from).includes(square)) {
      this.clearSelection();
      this.send(piece, square, MOVE_SECONDS, 0.055);
      this.events.onMoveRequest(from, square);
      return;
    }
    this.clearSelection();
    this.send(piece, from, 0.3, 0.05);
  };

  private readonly onPointerCancel = (e: PointerEvent) => {
    if (this.drag?.pointer === e.pointerId) {
      const { piece } = this.drag;
      this.drag = null;
      this.controls.enabled = true;
      this.clearSelection();
      this.send(piece, piece.square, 0.25, 0.04);
    }
  };

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    if (this.drag) {
      const { piece } = this.drag;
      const canvas = this.renderer.domElement;
      if (canvas.hasPointerCapture(this.drag.pointer)) canvas.releasePointerCapture(this.drag.pointer);
      this.drag = null;
      this.controls.enabled = true;
      this.send(piece, piece.square, 0.25, 0.04);
    }
    this.clearSelection();
  };

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    if (!this.closed) this.events.onLost();
  };

  private readonly onVisibility = () => {
    this.last = performance.now();
  };

  private select(square: string): void {
    this.selected = square;
    this.refreshMarkers();
    this.events.onSelect(square);
  }

  /* ----------------------------------- eye ------------------------------------ */

  private view(name: ViewMode): View {
    const side = this.state.mySide;
    const sign = side === "white" ? 1 : -1;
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
    return {
      position: new THREE.Vector3(0.58 * sign, lerp(2.72, 2.34, wide), 3.1 * sign),
      target: new THREE.Vector3(0, lerp(1.0, 0.94, wide), -0.16 * sign),
      fov: lerp(58, 51, wide),
    };
  }

  private apply(view: View): void {
    this.camera.position.copy(view.position);
    this.controls.target.copy(view.target);
    this.camera.fov = view.fov;
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** Slides to the current view. Never changes the board, the turn or the side. */
  look(): void {
    const to = this.view(this.viewMode);
    if (this.calm) {
      this.apply(to);
      return;
    }
    this.glide = {
      from: { position: this.camera.position.clone(), target: this.controls.target.clone(), fov: this.camera.fov },
      to,
      t: 0,
      duration: 1.25,
    };
  }

  /** Re-frames the player's default view, e.g. after the first state arrives. */
  faceMySide(): void {
    this.look();
  }

  private moveEye(dt: number): void {
    const { glide, camera, controls } = this;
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
    this.camera.updateProjectionMatrix();
    const changed = Math.abs(before - this.camera.aspect) > 0.2;
    // The board view is refitted so the whole board stays visible at any aspect.
    if (changed && this.opened && !this.drag && this.viewMode === "board") this.look();
  }

  /* ---------------------------------- frame ----------------------------------- */

  private follow(dt: number): void {
    const { drag } = this;
    if (!drag) return;
    const at = drag.piece.root.position;
    this.grabPlane.constant = -(at.y + drag.grip);
    const ray = this.rayCaster.ray;
    if (ray.direction.y < -0.015 && ray.intersectPlane(this.grabPlane, this.hit)) {
      this.reach.set(this.hit.x + drag.offset.x, this.hit.z + drag.offset.y);
      const far = this.reach.length();
      if (far > 0.83) this.reach.multiplyScalar(0.83 / far);
    }
    const targets = this.legalFor(drag.piece.square);
    let snap: string | null = null;
    let best = SQ * 0.92;
    for (const square of targets) {
      const p = bySquare(square);
      const d = Math.hypot(this.reach.x - p.x, this.reach.y - p.z);
      if (d < best) {
        best = d;
        snap = square;
      }
    }
    const to = snap
      ? bySquare(snap)
      : new THREE.Vector3(
          THREE.MathUtils.clamp(this.reach.x, -0.62, 0.62),
          BOARD_Y,
          THREE.MathUtils.clamp(this.reach.y, -0.62, 0.62),
        );
    const lift = snap ? 0.03 : 0.055;
    at.x = damp(at.x, to.x, 26, dt);
    at.z = damp(at.z, to.z, 26, dt);
    at.y = damp(at.y, BOARD_Y + lift, 14, dt);
    drag.piece.root.rotation.z = damp(drag.piece.root.rotation.z, 0, 12, dt);
    drag.piece.root.rotation.x = damp(drag.piece.root.rotation.x, 0, 12, dt);
    drag.piece.to.copy(at);
  }

  private movePieces(dt: number): void {
    let moved = false;
    let gone = false;
    if (this.drag) {
      this.follow(dt);
      moved = true;
    }
    for (const piece of this.pieces) {
      if (piece.t < 1) {
        piece.t = Math.min(1, piece.t + dt / Math.max(0.05, piece.duration));
        const e = piece.fade === "taking" ? easeOut(piece.t) : easeInOut(piece.t);
        const { root } = piece;
        root.position.lerpVectors(piece.from, piece.to, e);
        root.position.y += Math.sin(Math.PI * e) * piece.arc;
        const scale = lerp(piece.scaleFrom, piece.scaleTo, e);
        root.scale.setScalar(Math.max(0.02, scale));
        if (piece.t >= 1) {
          root.position.copy(piece.to);
          root.scale.setScalar(piece.scaleTo);
          if (piece.fade === "taking") gone = true;
          if (piece.fade === "appearing") piece.fade = "none";
        }
        moved = true;
      }
    }
    if (gone) {
      const removed = this.pieces.filter((p) => p.fade === "taking" && p.t >= 1);
      for (const piece of removed) {
        this.board.remove(piece.root);
      }
      if (removed.length) this.pieces = this.pieces.filter((p) => !removed.includes(p));
    }
    if (moved || this.hover !== this.lastHover) {
      this.lastHover = this.hover;
      this.shadowsStale = 2;
    }
  }

  private lastHover: string | null = null;

  private lightRoom(dt: number): void {
    const t = this.shared.time.value;
    const waver = (seed: number) =>
      1 + 0.06 * Math.sin(t * 7.1 + seed) * Math.sin(t * 3.3 + seed * 2.3) + 0.035 * Math.sin(t * 12.7 + seed * 1.9);
    const cloud = 0.95 + 0.05 * Math.sin(t * 0.17) + 0.03 * Math.sin(t * 0.41 + 1.2);
    this.moon.intensity = 6.4 * cloud;
    this.pipeline.look.moon.value = cloud;
    this.hemisphere.intensity = 0.64;
    this.candle.intensity = 0.42 * waver(0);
    this.stand.intensity = 3.2 * waver(2.1);
    this.door.intensity = 4.2 * waver(4.4);
    this.scene.environmentIntensity = 0.62;
    this.pipeline.look.exposure.value = 1.16;
    this.pipeline.look.bloom.value = 0.085;
    const eye = this.camera.position;
    const away = Math.max(1.2, eye.z - PICTURE.z);
    this.memory.picture.uniforms.uParallax.value.set(
      THREE.MathUtils.clamp(eye.x / away, -1, 1) * 0.045,
      THREE.MathUtils.clamp((eye.y - PICTURE.y) / away, -1, 1) * 0.04,
    );
    this.furniture.spheres.rotation.y = t * 0.09;
    for (const piece of this.pieces) {
      if (this.drag && piece === this.drag.piece) continue;
      if (piece.fade !== "none" || piece.t < 1) continue;
      const home = bySquare(piece.square);
      const hovered = this.hover !== null && piece.square === this.hover;
      piece.root.position.x = damp(piece.root.position.x, home.x, 20, dt);
      piece.root.position.z = damp(piece.root.position.z, home.z, 20, dt);
      piece.root.position.y = damp(piece.root.position.y, BOARD_Y + (hovered ? 0.008 : 0), 16, dt);
      piece.to.copy(piece.root.position);
    }
    // The selection ring breathes a little so it reads as "yours to move".
    if (this.ring.visible) {
      const s = 1 + 0.03 * Math.sin(t * 2.2);
      this.ring.scale.setScalar(s);
    }
  }

  private readonly tick = (now: number) => {
    if (this.closed) return;
    this.frameId = requestAnimationFrame(this.tick);
    const raw = Math.max(0.0005, (now - this.last) / 1000);
    this.last = now;
    const dt = Math.min(raw, 2.5);
    this.age += dt;
    this.shared.time.value += this.calm ? dt * 0.25 : dt;

    if (this.checkTile.visible) this.checkTile.material.opacity = this.calm ? 0.55 : 0.53 + 0.16 * Math.sin(this.age * 4);
    this.movePieces(dt);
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
      this.events.onReady();
    }
  };
}
