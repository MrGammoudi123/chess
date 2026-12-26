import type { Quality } from "./config";
import type { QualityPreset } from "@/lib/settings";

/** Applies the player's graphics choice on top of the hardware judgement. */
export function applyPreset(base: Quality, preset: QualityPreset, lowPower: boolean, software: boolean, dpr: number): Quality {
  let q: Quality = { ...base };
  if (preset === "low") {
    q = { ...q, maxScale: Math.min(dpr, 1) * 0.8, minScale: 0.5, samples: 0, shadowSize: 1024, cookieSize: 1024, candleShadow: false, shaftSteps: 10, shaftScale: 0.25, dust: 250, surfaceSize: 256 };
  } else if (preset === "medium") {
    q = { ...q, maxScale: Math.min(dpr, 1.25), minScale: 0.6, samples: 2, shadowSize: 2048, cookieSize: 1024, candleShadow: false, shaftSteps: 16, shaftScale: 0.34, dust: 500, surfaceSize: 512 };
  } else if (preset === "high") {
    q = { ...q, maxScale: Math.min(dpr, 1.75), minScale: 0.75, samples: 4, shadowSize: 2048, cookieSize: 2048, candleShadow: true, shaftSteps: 24, shaftScale: 0.5, dust: 1000, surfaceSize: 1024 };
  } else if (preset === "ultra") {
    q = { ...q, maxScale: Math.min(dpr, 2), minScale: 1, samples: 4, shadowSize: 4096, cookieSize: 2048, candleShadow: true, shaftSteps: 32, shaftScale: 0.5, dust: 1400, surfaceSize: 1024 };
  }
  if (lowPower) {
    q = { ...q, maxScale: Math.min(q.maxScale, 1), minScale: Math.min(q.minScale, 0.55), samples: 0, candleShadow: false, dust: Math.min(q.dust, 300), shaftSteps: Math.min(q.shaftSteps, 12) };
  }
  // Software rasterisers cannot afford the hardware budgets, whatever was chosen.
  if (software) {
    q = { ...q, maxScale: Math.min(q.maxScale, 0.7), minScale: Math.min(q.minScale, 0.4), samples: 0, shadowSize: 1024, cookieSize: 1024, candleShadow: false, shaftSteps: Math.min(q.shaftSteps, 12), shaftScale: Math.min(q.shaftScale, 0.34), dust: Math.min(q.dust, 300), surfaceSize: 256 };
  }
  return q;
}
