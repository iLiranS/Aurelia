import * as THREE from "three";
import type { BackdropPresetId, ImageFilterId } from "@/types/backdrop";

export const BACKDROP_PRESET_INDEX: Record<BackdropPresetId, number> = {
  aurora: 0,
  "liquid-silk": 1,
  starfield: 2,
};

export const IMAGE_FILTER_INDEX: Record<ImageFilterId, number> = {
  clean: 0,
  frosted: 1,
  ink: 2,
  duotone: 3,
  halftone: 4,
  prism: 5,
};

const BACKDROP_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const PROCEDURAL_BACKDROP_FRAGMENT_SHADER = /* glsl */ `
uniform int uPreset;
uniform vec3 uBgColor;
uniform vec3 uLeftColor;
uniform vec3 uRightColor;
uniform float uTime;
uniform float uFlowPhase;
uniform float uEnergy;
uniform float uBassEnergy;
uniform float uCenterX;
uniform float uStageAspect;
varying vec2 vUv;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    v += amp * noise2D(p);
    p = p * 2.04 + vec2(11.3, 7.1);
    amp *= 0.5;
  }
  return v;
}

float starLayer(vec2 uv, float scale, float density, float time) {
  vec2 gv = fract(uv * scale) - 0.5;
  vec2 id = floor(uv * scale);
  float rnd = hash21(id);
  if (rnd < density) return 0.0;

  vec2 offset = vec2(hash21(id + 13.7), hash21(id + 29.3)) - 0.5;
  float d = length(gv - offset * 0.65);
  float size = mix(0.025, 0.055, fract(rnd * 31.7));
  float star = smoothstep(size, 0.0, d);

  float twinkleSpeed = mix(1.2, 2.8, fract(rnd * 17.3));
  float twinkle = max(0.0, 0.45 + 0.55 * sin(time * twinkleSpeed + rnd * 62.83));
  return star * twinkle;
}

vec3 renderAurora(float focus) {
  vec2 uv = vec2(vUv.x * 2.6, vUv.y * 1.4);
  float n = fbm(uv + vec2(uFlowPhase * 0.08, -uFlowPhase * 0.045));

  float r1 = sin(vUv.x * 4.2 + n * 3.4 + uFlowPhase * 0.32) * 0.5 + 0.5;
  float r2 = sin(vUv.x * 6.5 - n * 2.8 - uFlowPhase * 0.24 + 1.7) * 0.5 + 0.5;
  float curtain = pow(r1, 2.2) * 0.65 + pow(r2, 2.6) * 0.45;

  float vMask = smoothstep(0.05, 0.42, vUv.y) * smoothstep(1.0, 0.62, vUv.y);
  float intensity = curtain * vMask * (0.45 + 0.55 * n + focus * uEnergy * 0.14);

  vec3 auroraCol = mix(
    uLeftColor,
    uRightColor,
    smoothstep(0.15, 0.85, vUv.x + (n - 0.5) * 0.35)
  );
  float strength = 0.17 + uEnergy * 0.02 + focus * uEnergy * 0.07;
  vec3 col = mix(uBgColor, auroraCol, clamp(intensity * strength, 0.0, 0.34));

  vec2 starUv = vec2(vUv.x * uStageAspect, vUv.y);
  float stars = starLayer(starUv, 18.0, 0.86, uTime) * 0.9
              + starLayer(starUv + vec2(4.2, 1.9), 30.0, 0.90, uTime * 0.8) * 0.55;
  float starMask = smoothstep(0.10, 0.38, vUv.y);
  vec3 starCol = mix(vec3(0.92, 0.95, 1.0), auroraCol, 0.25);
  col += starCol * stars * starMask * (0.52 + uEnergy * 0.06);
  return col;
}

vec3 renderLiquidSilk(float focus) {
  vec2 uv = vec2(vUv.x * 2.1, vUv.y * 1.45);
  float t = uFlowPhase * 0.11;

  float w1 = fbm(uv + vec2(t, -t * 0.6));
  float w2 = fbm(uv * 1.35 + vec2(-t * 0.75, t * 0.5) + vec2(w1 * 1.6, w1 * 0.9));
  float w3 = fbm(uv * 1.85 + vec2(w2 * 1.4, -w1 * 1.1) + vec2(3.7, 1.9));

  // Diagonal undulating silk folds with soft specular crest
  float fold = sin((vUv.x * 2.4 + vUv.y * 1.8) * 3.14159 + w2 * 4.2 + uFlowPhase * 0.16);
  float ridge = smoothstep(-0.2, 0.95, fold * 0.5 + 0.5) * (0.45 + 0.55 * w3);

  float vMask = smoothstep(0.02, 0.28, vUv.y) * smoothstep(1.0, 0.72, vUv.y);
  float bassSwell = smoothstep(0.65, 0.15, vUv.x) * uBassEnergy * 0.04;
  float lift = (0.14 + uEnergy * 0.02 + focus * uEnergy * 0.07 + bassSwell) * ridge * vMask;

  vec3 silkCol = mix(
    uLeftColor,
    uRightColor,
    smoothstep(0.12, 0.88, vUv.x + (w2 - 0.5) * 0.38)
  );
  vec3 highlight = mix(silkCol, vec3(0.95, 0.97, 1.0), 0.22);
  vec3 tint = mix(silkCol, highlight, pow(ridge, 2.2) * 0.55);

  return mix(uBgColor, tint, clamp(lift, 0.0, 0.34));
}

vec3 renderStarfield(float focus) {
  vec2 starUv = vec2(vUv.x * uStageAspect, vUv.y);
  vec2 drift1 = vec2(uFlowPhase * 0.012, -uFlowPhase * 0.008);
  vec2 drift2 = vec2(uFlowPhase * 0.022, -uFlowPhase * 0.014);
  vec2 drift3 = vec2(uFlowPhase * 0.036, -uFlowPhase * 0.020);

  // Subtle deep nebula haze behind the stars
  float neb = fbm(vec2(vUv.x * 2.2, vUv.y * 1.5) + vec2(uFlowPhase * 0.04, -uFlowPhase * 0.025));
  float nebMask = smoothstep(0.12, 0.75, neb) * smoothstep(0.04, 0.42, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
  vec3 nebCol = mix(uLeftColor, uRightColor, smoothstep(0.15, 0.85, vUv.x + (neb - 0.5) * 0.3));
  float nebStrength = 0.09 + uEnergy * 0.015 + focus * uEnergy * 0.05;
  vec3 col = mix(uBgColor, nebCol, clamp(nebMask * nebStrength, 0.0, 0.22));

  // 3 parallax star layers
  float sFar = starLayer(starUv + drift1, 28.0, 0.85, uTime * 0.75) * 0.45;
  float sMid = starLayer(starUv + drift2 + vec2(7.3, 2.1), 17.0, 0.87, uTime) * 0.75;
  float sNear = starLayer(starUv + drift3 + vec2(3.1, 8.7), 10.5, 0.92, uTime * 1.15) * 1.0;

  float starMask = smoothstep(0.03, 0.22, vUv.y);
  float localStarLift = 1.0 + (uEnergy * 0.08 + focus * uEnergy * 0.22);
  vec3 coolStar = mix(vec3(0.93, 0.96, 1.0), nebCol, 0.18);
  col += coolStar * (sFar + sMid + sNear) * starMask * 0.65 * localStarLift;

  return col;
}

void main() {
  float focus = exp(-pow((vUv.x - uCenterX) * 4.5, 2.0));
  vec3 col;
  if (uPreset == 1) {
    col = renderLiquidSilk(focus);
  } else if (uPreset == 2) {
    col = renderStarfield(focus);
  } else {
    col = renderAurora(focus);
  }
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}
`;

const IMAGE_BACKDROP_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uTex;
uniform sampler2D uKeyEnergyTex;
uniform float uHasTex;
uniform float uStageAspect;
uniform float uImageAspect;
uniform int uFilter;
uniform float uFilterStrength;
uniform float uReactive;
uniform float uDim;
uniform vec3 uBgColor;
uniform vec3 uLeftColor;
uniform vec3 uRightColor;
uniform float uTime;
uniform float uFlowPhase;
uniform float uEnergy;
uniform float uBassEnergy;
uniform float uCenterX;
varying vec2 vUv;

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

vec2 coverUv(vec2 uv, float stageAsp, float imgAsp) {
  vec2 centered = uv - 0.5;
  if (stageAsp > imgAsp) {
    centered.y *= imgAsp / max(0.01, stageAsp);
  } else {
    centered.x *= stageAsp / max(0.01, imgAsp);
  }
  // Subtle 1.8% bass-driven breathe zoom (never clips edges)
  centered /= (1.0 + uBassEnergy * 0.018);
  return centered + 0.5;
}

void main() {
  if (uHasTex < 0.5) {
    gl_FragColor = vec4(uBgColor, 1.0);
    #include <colorspace_fragment>
    return;
  }

  vec2 uv = clamp(coverUv(vUv, uStageAspect, uImageAspect), 0.001, 0.999);
  vec4 keyHit = texture2D(uKeyEnergyTex, vec2(vUv.x, 0.5));
  float keyReveal = keyHit.a * pow(1.0 - vUv.y, 3.8) * uReactive;
  float frostReveal = keyHit.a * pow(1.0 - vUv.y, 1.55) * uReactive;
  float strength = clamp(uFilterStrength, 0.0, 1.0);
  vec3 handAccent = mix(uLeftColor, uRightColor, smoothstep(0.15, 0.85, vUv.x));
  vec3 art = texture2D(uTex, uv).rgb;
  vec3 cleanCol = art + mix(art * 0.35 + 0.08, keyHit.rgb * 0.32, 0.55) * keyReveal;
  vec3 col = cleanCol;

  if (uFilter == 1 && strength > 0.001) {
    // Frosted: smooth 8-tap ring blur scaled from 0 -> heavy frosted glass, clearing locally on play
    float clearMask = clamp(frostReveal * 1.15, 0.0, 0.92);
    float ringRadius = 0.014 * strength * (1.0 - clearMask * 0.78);
    float maxLod = 2.25 * strength;
    float lod = mix(maxLod, maxLod * 0.65, clearMask);
    vec3 blurred = texture2D(uTex, uv, lod).rgb * 0.24;
    float wRing = 0.76 / 8.0;
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 0.78539816;
      vec2 off = vec2(cos(ang), sin(ang) * uStageAspect) * ringRadius;
      blurred += texture2D(uTex, clamp(uv + off, 0.001, 0.999), lod).rgb * wRing;
    }
    col = mix(blurred, art, clearMask * 0.88);
    float frost = (hash21(gl_FragCoord.xy) - 0.5) * (0.018 * strength) * (1.0 - clearMask * 0.75);
    col = clamp(col + frost, 0.0, 1.0);
    col = mix(cleanCol, col, smoothstep(0.0, 0.08, strength));
  } else if (uFilter == 2 && strength > 0.001) {
    // Ink (Glowing Line-Art): 4-tap mip-filtered contour detection tinted in theme colors
    float reactEnergy = uEnergy * uReactive;
    vec2 stepUv = vec2(0.0022, 0.0022 * uStageAspect);
    float edgeLod = 0.75;
    vec3 cL = texture2D(uTex, clamp(uv - vec2(stepUv.x, 0.0), 0.001, 0.999), edgeLod).rgb;
    vec3 cR = texture2D(uTex, clamp(uv + vec2(stepUv.x, 0.0), 0.001, 0.999), edgeLod).rgb;
    vec3 cD = texture2D(uTex, clamp(uv - vec2(0.0, stepUv.y), 0.001, 0.999), edgeLod).rgb;
    vec3 cU = texture2D(uTex, clamp(uv + vec2(0.0, stepUv.y), 0.001, 0.999), edgeLod).rgb;
    vec3 lumaW = vec3(0.299, 0.587, 0.114);
    float gx = dot(cR, lumaW) - dot(cL, lumaW);
    float gy = dot(cU, lumaW) - dot(cD, lumaW);
    float edge = length(vec2(gx, gy));
    float ink = smoothstep(0.055, 0.26, edge);
    vec3 darkPaper = mix(uBgColor * 1.15, art * 0.42, 0.48);
    vec3 strokeCol = mix(handAccent, mix(art, vec3(1.0), 0.35), 0.35);
    vec3 inked = darkPaper + strokeCol * ink * (0.95 + reactEnergy * 0.28);
    inked += keyHit.rgb * keyReveal * (0.18 + ink * 0.65);
    col = clamp(mix(art, inked, strength), 0.0, 1.0);
  } else if (uFilter == 3 && strength > 0.001) {
    // Duotone: theme-synced split-tone wash; played keys paint original color back in
    float lum = dot(art, vec3(0.299, 0.587, 0.114));
    float curved = smoothstep(0.04, 0.96, pow(clamp(lum, 0.0, 1.0), 0.92));
    vec3 shadowCol = mix(uBgColor * 0.85, uLeftColor * 0.32, 0.45);
    vec3 midCol = mix(uLeftColor, uRightColor, smoothstep(0.15, 0.85, vUv.x));
    vec3 hiCol = mix(uRightColor, vec3(0.96, 0.98, 1.0), 0.62);
    vec3 duo = curved < 0.5
      ? mix(shadowCol, midCol, curved * 2.0)
      : mix(midCol, hiCol, (curved - 0.5) * 2.0);
    float colorReveal = clamp(keyReveal * 0.95, 0.0, 0.85);
    vec3 styled = mix(duo, art, colorReveal * 0.72);
    col = mix(art, styled, 0.88 * strength);
    col += keyHit.rgb * keyReveal * (0.14 * strength);
    col = clamp(col, 0.0, 1.0);
  } else if (uFilter == 4 && strength > 0.001) {
    // Halftone: stylized dot-matrix print with localized per-key dot bloom & hand-color shimmer
    vec3 soft = texture2D(uTex, uv, 1.4 * strength).rgb;
    float lum = dot(soft, vec3(0.299, 0.587, 0.114));
    vec2 grid = vUv * vec2(78.0 * uStageAspect, 78.0);
    vec2 cell = fract(grid) - 0.5;
    float reactEnergy = uEnergy * uReactive;
    float baseRadius = sqrt(clamp(lum, 0.0, 1.0)) * (0.50 + reactEnergy * 0.06);
    float radius = clamp(baseRadius + keyReveal * 0.24, 0.05, 0.64);
    float dotMask = smoothstep(radius + 0.06, radius - 0.06, length(cell));
    vec3 litDot = mix(soft * 1.15, mix(soft * 1.25, keyHit.rgb * 1.15, 0.45), clamp(keyReveal * 0.9, 0.0, 1.0));
    vec3 printed = mix(soft * 0.38, litDot, dotMask);
    col = mix(soft, printed, 0.85 * strength);
  } else if (uFilter == 5 && strength > 0.001) {
    // Prism: subtle radial optical chromatic aberration with bass + per-key dispersion (no scanlines)
    vec2 fromCenter = uv - 0.5;
    float edge = length(fromCenter);
    vec2 radialDir = edge > 0.0001 ? (fromCenter / edge) : vec2(1.0, 0.0);
    float reactBass = uBassEnergy * uReactive;
    float baseShift = (0.0018 + reactBass * 0.0055) * strength * (0.35 + edge * 1.35);
    float keyShift = keyReveal * 0.0045 * strength;
    vec2 splitVec = radialDir * baseShift + vec2(0.0, keyShift);
    float r = texture2D(uTex, clamp(uv + splitVec, 0.001, 0.999)).r;
    float g = art.g;
    float b = texture2D(uTex, clamp(uv - splitVec, 0.001, 0.999)).b;
    col = vec3(r, g, b);
    col += mix(handAccent, keyHit.rgb, 0.6) * keyReveal * (0.14 * strength);
    col = clamp(col, 0.0, 1.0);
  }

  // Mandatory post-filter legibility pass: darken toward uBgColor so falling notes stay crisp
  float effectiveFilterMix = uFilter == 0 ? 0.0 : smoothstep(0.0, 0.1, strength);
  float localLift = mix(keyReveal * 0.08, uEnergy * 0.05, effectiveFilterMix);
  float effectiveDim = clamp(uDim - localLift, 0.12, 0.90);
  vec3 finalCol = mix(col, uBgColor, effectiveDim);
  float vig = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.88, vUv.y);
  finalCol = mix(uBgColor, finalCol, 0.65 + 0.35 * vig);

  gl_FragColor = vec4(finalCol, 1.0);
  #include <colorspace_fragment>
}
`;

const GUIDE_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 mvPosition = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPosition;
}
`;

const GUIDE_FRAGMENT_SHADER = /* glsl */ `
uniform float uAxis;
uniform float uCoreAlpha;
uniform float uShadowAlpha;
varying vec2 vUv;

void main() {
  float coord = uAxis < 0.5 ? vUv.x : vUv.y;
  float dist = abs(coord - 0.5) * 2.0;
  float aa = max(fwidth(dist), 0.12);
  float core = 1.0 - smoothstep(0.14 - aa * 0.5, 0.14 + aa * 0.5, dist);
  float shadow = exp(-dist * dist * 5.5);
  float sAlpha = shadow * uShadowAlpha * (1.0 - core);
  float cAlpha = core * uCoreAlpha;
  float alpha = clamp(cAlpha + sAlpha, 0.0, 1.0);
  vec3 col = alpha > 0.0001 ? vec3(cAlpha / alpha) : vec3(0.0);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}
`;

export function createProceduralBackdropMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uPreset: { value: 0 },
      uBgColor: { value: new THREE.Color("#080a10") },
      uLeftColor: { value: new THREE.Color("#a78bfa") },
      uRightColor: { value: new THREE.Color("#7dd3fc") },
      uTime: { value: 0 },
      uFlowPhase: { value: 0 },
      uEnergy: { value: 0 },
      uBassEnergy: { value: 0 },
      uCenterX: { value: 0.5 },
      uStageAspect: { value: 1.6 },
    },
    vertexShader: BACKDROP_VERTEX_SHADER,
    fragmentShader: PROCEDURAL_BACKDROP_FRAGMENT_SHADER,
    transparent: false,
    depthWrite: false,
    toneMapped: false,
  });
}

export function createImageBackdropMaterial(
  keyEnergyTex?: THREE.Texture | null
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: null },
      uKeyEnergyTex: { value: keyEnergyTex ?? null },
      uHasTex: { value: 0 },
      uStageAspect: { value: 1.6 },
      uImageAspect: { value: 16 / 9 },
      uFilter: { value: 0 },
      uFilterStrength: { value: 0.75 },
      uReactive: { value: 1 },
      uDim: { value: 0.55 },
      uBgColor: { value: new THREE.Color("#080a10") },
      uLeftColor: { value: new THREE.Color("#a78bfa") },
      uRightColor: { value: new THREE.Color("#7dd3fc") },
      uTime: { value: 0 },
      uFlowPhase: { value: 0 },
      uEnergy: { value: 0 },
      uBassEnergy: { value: 0 },
      uCenterX: { value: 0.5 },
    },
    vertexShader: BACKDROP_VERTEX_SHADER,
    fragmentShader: IMAGE_BACKDROP_FRAGMENT_SHADER,
    transparent: false,
    depthWrite: false,
    toneMapped: false,
  });
}

export function createDualContrastGuideMaterial(
  axis: "vertical" | "horizontal",
  coreAlpha = 0.09,
  shadowAlpha = 0.0
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAxis: { value: axis === "vertical" ? 0 : 1 },
      uCoreAlpha: { value: coreAlpha },
      uShadowAlpha: { value: shadowAlpha },
    },
    vertexShader: GUIDE_VERTEX_SHADER,
    fragmentShader: GUIDE_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}
