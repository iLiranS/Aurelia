import * as THREE from "three";

export type NoteStyleId = "classic" | "ribbon" | "glass" | "comet";

export const NOTE_STYLE_INDEX: Record<NoteStyleId, number> = {
  classic: 0,
  ribbon: 1,
  glass: 2,
  comet: 3,
};

const VERTEX_SHADER = /* glsl */ `
attribute vec2 aNoteDims;
attribute vec3 aNoteColor;
attribute float aStrike;

varying vec2 vUv;
varying vec2 vNoteDims;
varying vec3 vNoteColor;
varying float vStrike;

void main() {
  vUv = uv;
  vNoteDims = aNoteDims;
  vNoteColor = aNoteColor;
  vStrike = aStrike;

  vec4 mvPosition = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  mvPosition = modelViewMatrix * mvPosition;

  gl_Position = projectionMatrix * mvPosition;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform vec2 uPxPerWorld;
uniform float uHaloPadPx;
uniform int uNoteStyle;

varying vec2 vUv;
varying vec2 vNoteDims;
varying vec3 vNoteColor;
varying float vStrike;

void main() {
  vec2 notePx = vNoteDims * uPxPerWorld;
  vec2 quadPx = notePx + vec2(uHaloPadPx * 2.0);
  vec2 halfPx = notePx * 0.5;
  vec2 p = (vUv - 0.5) * quadPx;

  // Tighter architectural corners for Ribbon / Glass, softer for Classic / Comet
  float maxR = (uNoteStyle == 1) ? 3.0 : (uNoteStyle == 2 ? 3.5 : 5.0);
  float r = min(maxR, min(halfPx.x, halfPx.y) * 0.85);
  vec2 q = abs(p) - (halfPx - vec2(r));
  float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;

  float shapeMask = 1.0 - smoothstep(-0.75, 0.75, dist);

  float lum = max(vNoteColor.r, max(vNoteColor.g, vNoteColor.b));
  float activeMask = smoothstep(0.20, 0.36, lum);

  // Outer SDF halo (0 cost when uHaloPadPx == 0, suppressed on ghosted inactive-hand notes)
  float haloAlpha = 0.0;
  if (uHaloPadPx > 0.5 && dist > -0.75) {
    float falloff = exp(-max(dist, 0.0) * 0.26) * smoothstep(uHaloPadPx, 0.0, dist);
    haloAlpha = falloff * mix(0.42, 0.78, vStrike) * activeMask;
  }

  if (max(shapeMask, haloAlpha) < 0.01) discard;

  float distFromBottomPx = max(0.0, p.y + halfPx.y);
  float ny = clamp(distFromBottomPx / max(1.0, notePx.y), 0.0, 1.0);
  float capHeightGuard = smoothstep(5.0, 10.0, notePx.y);
  float leadCap = (1.0 - smoothstep(1.2, 2.5, distFromBottomPx)) * activeMask * capHeightGuard;

  vec3 bodyCol = vNoteColor;
  float bodyOpacity = 1.0;

  if (uNoteStyle == 0) {
    // 0: Classic — clean vertical gradient + subtle inner rim + crisp bottom leading edge
    float vertGrad = mix(1.08, 0.86, ny);
    float rim = smoothstep(-2.5, -0.5, dist) * 0.22;
    bodyCol = vNoteColor * (vertGrad + rim) * mix(1.0, 1.10, vStrike);
    bodyCol = mix(bodyCol, mix(vNoteColor * 1.25, vec3(1.0), 0.45), leadCap * 0.50);
  } else if (uNoteStyle == 1) {
    // 1: Ribbon — flat two-tone fold, crisp angled light-slice, razor rim & attack cap
    float vertGrad = mix(1.05, 0.90, ny);
    float fold = smoothstep(-0.75, 0.75, p.x);
    float facetShade = mix(1.045, 0.935, fold * activeMask);

    float diagCoord = (halfPx.y - p.y) + p.x * 0.75;
    float slice = (1.0 - smoothstep(10.0, 11.5, diagCoord)) * smoothstep(-1.0, 0.5, diagCoord);
    float sliceMask = slice * smoothstep(18.0, 32.0, notePx.y) * activeMask;

    float innerRim = smoothstep(-1.6, -0.45, dist) * (1.0 - smoothstep(-0.45, 0.35, dist));
    bodyCol = vNoteColor * (vertGrad * facetShade) * mix(1.0, 1.10, vStrike);
    bodyCol = mix(bodyCol, vec3(1.0), sliceMask * 0.11 + innerRim * 0.20 * activeMask);
    bodyCol = mix(bodyCol, mix(vNoteColor * 1.25, vec3(1.0), 0.45), leadCap * 0.55);
  } else if (uNoteStyle == 2) {
    // 2: Glass — Liquid Glass translucent body, luminous 1.5px rim & soft diagonal sheen
    float border = smoothstep(-2.2, -0.6, dist) * (1.0 - smoothstep(-0.2, 0.6, dist));
    float nx = clamp(p.x / max(1.0, halfPx.x), -1.0, 1.0);
    float sheen = exp(-pow((nx + 0.38 - ny * 0.25) * 3.2, 2.0)) * activeMask;

    float vertGrad = mix(1.08, 0.88, ny);
    bodyCol = vNoteColor * vertGrad * mix(1.0, 1.14, vStrike);
    bodyCol = mix(bodyCol, mix(vNoteColor * 1.35, vec3(1.0), 0.48), border * (0.65 + 0.25 * vStrike) * activeMask);
    bodyCol = mix(bodyCol, vec3(1.0), sheen * 0.16);
    bodyCol = mix(bodyCol, mix(vNoteColor * 1.25, vec3(1.0), 0.45), leadCap * 0.45);

    float interiorAlpha = mix(0.68, 0.94, vStrike);
    bodyOpacity = clamp(max(interiorAlpha, border * 0.98 + leadCap * 0.30), 0.0, 1.0);
  } else {
    // 3: Comet — vivid attack head tapering smoothly in opacity/intensity toward top tail
    float decayCurve = pow(1.0 - ny, 0.72);
    float tailBoost = mix(0.78, 1.10, decayCurve);
    float innerRim = smoothstep(-1.8, -0.4, dist) * (1.0 - smoothstep(-0.3, 0.4, dist));

    bodyCol = vNoteColor * tailBoost * mix(1.0, 1.12, vStrike);
    bodyCol = mix(bodyCol, vec3(1.0), innerRim * 0.14 * decayCurve * activeMask);
    bodyCol = mix(bodyCol, mix(vNoteColor * 1.3, vec3(1.0), 0.50), leadCap * 0.65);

    float tailAlpha = mix(0.28, 1.0, pow(1.0 - ny, 0.62));
    bodyOpacity = mix(tailAlpha, 1.0, vStrike * 0.55);
  }

  // Luminous impact tip along the bottom 18px edge when crossing the hit line
  if (vStrike > 0.5) {
    float tipMask = 1.0 - smoothstep(0.0, 18.0, distFromBottomPx);
    bodyCol = mix(bodyCol, vec3(1.0), 0.30 * tipMask);
    bodyCol *= mix(1.0, 1.45, tipMask);
  }

  float bodyAlpha = shapeMask * bodyOpacity;
  float finalAlpha = max(bodyAlpha, haloAlpha);
  if (finalAlpha < 0.01) discard;

  vec3 haloCol = vNoteColor * mix(1.15, 1.38, vStrike);
  vec3 finalCol = mix(haloCol, bodyCol, shapeMask);
  gl_FragColor = vec4(finalCol, finalAlpha);
}
`;

export function createNoteShaderMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPxPerWorld: { value: new THREE.Vector2(24, 8) },
      uHaloPadPx: { value: 13.0 },
      uNoteStyle: { value: 0 },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}
