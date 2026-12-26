/** Local preferences. Gameplay mute and volume stay in the original room-audio key. */
import { useSyncExternalStore } from "react";
import type { AnimationSpeed } from "./motion";

export type ViewMode = "library" | "board" | "player";
export type QualityPreset = "auto" | "low" | "medium" | "high" | "ultra";

export interface Settings {
  master: number;
  ambience: number;
  quality: QualityPreset;
  lowPower: boolean;
  motion: "system" | "reduced" | "full";
  camera: ViewMode;
  coordinates: boolean;
  markers: boolean;
  speed: AnimationSpeed;
  cinematics: boolean;
  chatMuted: boolean;
  highContrast: boolean;
  rotateLocal: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  master: 1,
  ambience: 0,
  quality: "auto",
  lowPower: false,
  motion: "system",
  camera: "library",
  coordinates: true,
  markers: true,
  speed: "normal",
  cinematics: true,
  chatMuted: false,
  highContrast: false,
  rotateLocal: false,
};

const KEY = "midnight:settings";

export function parseSettings(raw: string | null): Settings {
  const out: Settings = { ...DEFAULT_SETTINGS };
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    return out;
  }
  const unit = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : d);
  const pick = <T extends string>(v: unknown, options: readonly T[], d: T): T => (options.includes(v as T) ? (v as T) : d);
  out.master = unit(data.master, out.master);
  out.ambience = unit(data.ambience, out.ambience);
  out.quality = pick(data.quality, ["auto", "low", "medium", "high", "ultra"], out.quality);
  out.motion = pick(data.motion, ["system", "reduced", "full"], out.motion);
  out.camera = pick(data.camera, ["library", "board", "player"], out.camera);
  out.speed = pick(data.speed, ["slow", "normal", "fast"], out.speed);
  for (const key of ["lowPower", "coordinates", "markers", "cinematics", "chatMuted", "highContrast", "rotateLocal"] as const) {
    if (typeof data[key] === "boolean") out[key] = data[key] as boolean;
  }
  return out;
}

let cache: Settings | null = null;
const listeners = new Set<() => void>();

export function readSettings(): Settings {
  if (cache) return cache;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    /* storage blocked: defaults for this visit */
  }
  return (cache = parseSettings(raw));
}

export function updateSettings(patch: Partial<Settings>): void {
  cache = { ...readSettings(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* kept in memory */
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, readSettings, () => DEFAULT_SETTINGS);
}

export function isCalm(settings: Settings): boolean {
  if (settings.motion !== "system") return settings.motion === "reduced";
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
