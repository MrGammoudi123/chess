import * as THREE from "three";

/** Interior dimensions of the library, in metres. The table stands at the origin. */
export const ROOM = {
  halfW: 5,
  back: -4.8,
  front: 5.4,
  spring: 4.7,
  apex: 7.9,
} as const;

/** Three lancet windows in the left-hand wall. */
export const WINDOW = {
  centres: [-3.0, -0.4, 2.2],
  width: 1.6,
  sill: 1.25,
  spring: 3.2,
  /** World x of the tracery and glass, halfway through the wall. */
  plane: -5.28,
} as const;

/** The blind arch in the back wall that holds the picture frame. */
export const NICHE = { width: 2.5, sill: 0.9, spring: 3.05, back: -5.04 } as const;

export const PICTURE = { width: 1.52, height: 1.891, y: 2.42, z: -5.0 } as const;

export const TABLE_Y = 0.78;
export const BOARD_Y = 0.8;
export const SQ = 0.125;
export const BOARD_BORDER = 0.07;
export const BOARD_SPAN = SQ * 8 + BOARD_BORDER * 2;

/**
 * Direction the moonlight travels. It is aimed so that the beam through the
 * window nearest the picture falls across the middle of the chessboard.
 */
export const MOONLIGHT = new THREE.Vector3(5.28, -2.4, 3.0).normalize();

export const COLD = new THREE.Color().setRGB(0.6, 0.77, 1.0);
export const WARM = new THREE.Color().setRGB(1.0, 0.64, 0.31);

/** File a–h → 0–7, rank 1–8 → 0–7. White sits on the +z side. */
export function squareToWorld(file: number, rank: number, y = BOARD_Y): THREE.Vector3 {
  return new THREE.Vector3((file - 3.5) * SQ, y, (3.5 - rank) * SQ);
}

/** The move that ends the game: queen from d3 to h7, guarded by the bishop on c2. */
export const HOME_SQUARE = { file: 3, rank: 2 } as const;
export const MARKED_SQUARE = { file: 7, rank: 6 } as const;

/** Uniform values shared by every shader that reacts to time, moonlight or the memory. */
export interface Shared {
  time: { value: number };
  /** 0 in the dark library, 1 when the picture's light fills the room. */
  memory: { value: number };
  moonMatrix: { value: THREE.Matrix4 };
  moonCookie: { value: THREE.Texture | null };
}

export interface Quality {
  /** Upper limit for device pixels per CSS pixel. */
  maxScale: number;
  minScale: number;
  samples: number;
  shadowSize: number;
  cookieSize: number;
  candleShadow: boolean;
  shaftSteps: number;
  shaftScale: number;
  dust: number;
  surfaceSize: number;
}
