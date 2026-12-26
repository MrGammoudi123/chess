/** Additions around the playing board: capture trays, coordinates, contact shadows and the framed memento. */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Chess } from "chess.js";
import { BOARD_SPAN, BOARD_BORDER, BOARD_Y, SQ, TABLE_Y } from "./config";
import type { Materials } from "./materials";
import { place } from "./util";

export const TRAY_SCALE = 0.76;
const TRAY = { x: 0.705, z: 0.07, width: 0.215, length: 0.43, height: 0.014 };

/** Slot for the n-th captured piece of a colour. Red pieces rest on White's right, ivory on Black's. */
export function traySlot(colour: "w" | "b", index: number): THREE.Vector3 {
  const side = colour === "b" ? 1 : -1;
  const column = index % 3;
  const row = Math.floor(index / 3);
  return new THREE.Vector3(side * (TRAY.x + (column - 1) * 0.067), TABLE_Y + TRAY.height, TRAY.z + side * (2 - row) * 0.079);
}

export function buildTrays(m: Materials): THREE.Group {
  const group = new THREE.Group();
  const velvet = new THREE.MeshStandardMaterial({ color: new THREE.Color(0x3a0c14), roughness: 0.96, metalness: 0 });
  // Both trays are merged by material: three draw calls instead of eighteen.
  const parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  for (const side of [-1, 1]) {
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, material: THREE.Material) => {
      const box = new THREE.BoxGeometry(w, h, d).translate(side * TRAY.x + x, TABLE_Y + y, TRAY.z + z);
      parts.set(material, [...(parts.get(material) ?? []), box]);
    };
    add(TRAY.width, TRAY.height - 0.001, TRAY.length, 0, (TRAY.height - 0.001) / 2, 0, velvet);
    // Carved rim with a fine brass line.
    for (const s of [-1, 1]) {
      add(0.014, 0.024, TRAY.length + 0.028, s * (TRAY.width / 2 + 0.007), 0.012, 0, m.walnutDark);
      add(TRAY.width, 0.024, 0.014, 0, 0.012, s * (TRAY.length / 2 + 0.007), m.walnutDark);
      add(0.003, 0.0016, TRAY.length + 0.028, s * (TRAY.width / 2 + 0.007), 0.0248, 0, m.brass);
      add(TRAY.width, 0.0016, 0.003, 0, 0.0248, s * (TRAY.length / 2 + 0.007), m.brass);
    }
  }
  for (const [material, boxes] of parts) {
    const mesh = new THREE.Mesh(mergeGeometries(boxes), material);
    mesh.receiveShadow = true;
    boxes.forEach((b) => b.dispose());
    group.add(mesh);
  }
  return group;
}

export function buildCoordinates() {
  const size = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, opacity: 0.8 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(BOARD_SPAN, BOARD_SPAN).rotateX(-Math.PI / 2), material);
  mesh.position.y = BOARD_Y + 0.0008;
  mesh.renderOrder = 1;
  const paint = (side: "white" | "black") => {
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = "#d9c293";
    ctx.font = '40px "IM Fell DW Pica", serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const scale = size / BOARD_SPAN;
    const border = (BOARD_BORDER / 2) * scale;
    const label = (text: string, x: number, y: number) => {
      ctx.save();
      ctx.translate(x, y);
      if (side === "black") ctx.rotate(Math.PI);
      ctx.fillText(text, 0, 0);
      ctx.restore();
    };
    for (let i = 0; i < 8; i++) {
      const at = (BOARD_BORDER + SQ * (i + 0.5)) * scale;
      label("abcdefgh"[i]!, at, size - border);
      label("abcdefgh"[i]!, at, border);
      label(String(8 - i), border, at);
      label(String(8 - i), size - border, at);
    }
    texture.needsUpdate = true;
  };
  paint("white");
  return { mesh, paint, dispose: () => texture.dispose() };
}

/** One soft instanced disc under every piece. */
export class ContactShadows {
  readonly mesh: THREE.InstancedMesh;
  private readonly fade: THREE.InstancedBufferAttribute;

  constructor(count: number) {
    const geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.fade = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    geometry.setAttribute("aFade", this.fade);
    const material = new THREE.ShaderMaterial({
      vertexShader: "attribute float aFade; varying vec2 vUv; varying float vFade; void main() { vUv = uv; vFade = aFade; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }",
      fragmentShader: "varying vec2 vUv; varying float vFade; void main() { float a = smoothstep(1.0, 0.15, length(vUv - 0.5) * 2.0); gl_FragColor = vec4(0.0, 0.0, 0.0, a * a * 0.7 * vFade); }",
      transparent: true,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, count);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = 0;
  }

  update(pieces: { position: THREE.Vector3; radius: number }[]) {
    pieces.forEach((p, i) => {
      const onBoard = Math.abs(p.position.x) < BOARD_SPAN / 2 && Math.abs(p.position.z) < BOARD_SPAN / 2;
      const floor = onBoard ? BOARD_Y : TABLE_Y + TRAY.height;
      const lift = Math.max(0, p.position.y - floor);
      this.mesh.setMatrixAt(i, place(p.position.x, floor + 0.0012, p.position.z, 0, 0, 0, p.radius * 2 * (1.5 + lift * 6)));
      this.fade.setX(i, 1 / (1 + lift * 26));
    });
    this.mesh.count = pieces.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.fade.needsUpdate = true;
  }
}

/** The final position, drawn like an engraving for the empty gilt frame. The memory painting is never altered. */
export function paintMemento(chess: Chess, end: { reason: string; result: string }): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 637;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#d9c7a0";
  ctx.fillRect(0, 0, 512, 637);
  const cell = 52;
  const x0 = (512 - cell * 8) / 2;
  const y0 = 84;
  chess.board().forEach((row, r) =>
    row.forEach((piece, f) => {
      ctx.fillStyle = (r + f) % 2 ? "#9b7b52" : "#e8dabb";
      ctx.fillRect(x0 + f * cell, y0 + r * cell, cell, cell);
      if (!piece) return;
      ctx.fillStyle = piece.color === "w" ? "#fff8e4" : "#4a1219";
      ctx.strokeStyle = "#2a1b10";
      ctx.lineWidth = 1.4;
      ctx.font = "46px serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const glyph = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" }[piece.type] + "\uFE0E";
      ctx.fillText(glyph, x0 + f * cell + cell / 2, y0 + r * cell + cell / 2 + 3);
      ctx.strokeText(glyph, x0 + f * cell + cell / 2, y0 + r * cell + cell / 2 + 3);
    }),
  );
  ctx.fillStyle = "#3b2413";
  ctx.textAlign = "center";
  ctx.font = '40px "IM Fell DW Pica", serif';
  ctx.fillText(end.result === "1/2-1/2" ? "A drawn game" : end.result === "1-0" ? "Ivory prevailed" : "Red prevailed", 256, 52);
  ctx.font = '30px "IM Fell DW Pica", serif';
  ctx.fillText(`${end.result} · ${end.reason}`, 256, 556);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
