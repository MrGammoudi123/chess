import * as THREE from "three";
import { paintBoard, paintRug, paintTapestry, paintWaxGlow, type SurfaceBaker } from "./textures";

export type Materials = ReturnType<typeof createMaterials>;

const linear = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b);

export function createMaterials(baker: SurfaceBaker, anisotropy: number, boardSize: number) {
  const stone = baker.bake("stone", 0.0105);
  const floor = baker.bake("floor", 0.007);
  const walnut = baker.bake("walnut", 0.0032);
  const gilt = baker.bake("gilt", 0.034);
  baker.finish();

  const standard = (p: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial(p);
  const leather = (hex: string) => standard({ color: hex, roughness: 0.62 });
  const waxGlow = paintWaxGlow();

  const lacquer = (color: THREE.ColorRepresentation, roughness: number) =>
    new THREE.MeshPhysicalMaterial({ color, roughness, clearcoat: 0.55, clearcoatRoughness: 0.22 });

  return {
    stone: standard({ ...stone, roughness: 1 }),
    trim: standard({ color: linear(0.3, 0.29, 0.27), roughness: 0.86 }),
    floor: standard({ ...floor, roughness: 1 }),
    walnut: standard({ ...walnut, color: linear(1.35, 1.2, 1.1), roughness: 1.15 }),
    walnutDark: standard({ ...walnut, color: linear(0.62, 0.56, 0.52), roughness: 1.25 }),
    polished: standard({ ...walnut, color: linear(1.5, 1.12, 0.92), roughnessMap: null, roughness: 0.33, normalScale: new THREE.Vector2(0.14, 0.14) }),
    iron: standard({ color: linear(0.045, 0.045, 0.05), roughness: 0.52, metalness: 0.75 }),
    brass: standard({ color: linear(0.8, 0.55, 0.24), roughness: 0.3, metalness: 1 }),
    gilt: standard({ ...gilt, roughness: 1, metalness: 1 }),
    leaf: standard({ color: linear(0.86, 0.58, 0.25), roughness: 0.36, metalness: 1 }),
    wax: standard({
      color: "#eadcc0",
      roughness: 0.5,
      emissive: "#ff8f3c",
      emissiveMap: waxGlow,
      emissiveIntensity: 0.85,
    }),
    waxCold: standard({
      color: "#e4dac6",
      roughness: 0.5,
      emissive: "#ff8f3c",
      emissiveMap: waxGlow,
      emissiveIntensity: 0,
    }),
    tapestry: standard({ map: paintTapestry(anisotropy), roughness: 0.94 }),
    leatherRed: leather("#6a231b"),
    leatherBlue: leather("#1f3347"),
    leatherGreen: leather("#26382a"),
    leatherTan: leather("#7a4726"),
    paper: standard({ color: "#c9b78f", roughness: 0.95 }),
    stem: standard({ color: "#6b5638", roughness: 0.95 }),
    ivory: lacquer("#cdb388", 0.44),
    ivoryQueen: lacquer("#dcc69c", 0.4),
    red: lacquer("#7e1510", 0.38),
    rug: standard({ map: paintRug(anisotropy), roughness: 0.97 }),
    board: standard({ map: paintBoard(boardSize, anisotropy), roughness: 0.3 }),
  };
}

/**
 * Gives a material a moonlit rim that brightens with `uGlow`, so the piece that
 * can finish the game reads as alive without changing its colour.
 */
export function addRim(material: THREE.MeshPhysicalMaterial, glow: { value: number }) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGlow = glow;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uGlow;")
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
        {
          float rim = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
          totalEmissiveRadiance += vec3(0.42, 0.62, 1.0) * (pow(rim, 2.4) * 1.5 + 0.05) * uGlow;
        }`,
      );
  };
  material.customProgramCacheKey = () => "rim";
}
