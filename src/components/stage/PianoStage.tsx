import React, { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { Canvas, useFrame, useThree } from "@react-three/fiber";

const StagePerfOverlay = import.meta.env.DEV
  ? React.lazy(() =>
      import("./StagePerfOverlay").then((m) => ({ default: m.StagePerfOverlay }))
    )
  : null;
import { FallingNotes } from "./FallingNotes";
import { NoteHighlight } from "./NoteHighlight";
import { MeasureLines } from "./MeasureLines";
import { CountInOverlay } from "./CountInOverlay";
import { ListPreviewDriver } from "./ListPreviewDriver";
import { PianoKeyboard } from "./PianoKeyboard";
import { HitEffects } from "./HitEffects";
import { PianoPointerOverlay } from "./PianoPointerOverlay";
import { NoteLabelsOverlay } from "./NoteLabelsOverlay";
import {
  BACKDROP_PRESET_INDEX,
  createDualContrastGuideMaterial,
  createImageBackdropMaterial,
  createKeyRaysMaterial,
  createProceduralBackdropMaterial,
} from "./backdropShader";
import { useThemeStore } from "@/stores/useThemeStore";
import { usePlaybackStore, cancelCountIn } from "@/stores/usePlaybackStore";
import { useMidiStore } from "@/stores/useMidiStore";
import { useViewStore } from "@/stores/useViewStore";
import { useBackgroundStore } from "@/stores/useBackgroundStore";
import { DEFAULT_STAGE_BACKDROP } from "@/types/backdrop";
import { activeNotes } from "@/engine/activeNotes";
import { reactiveEnergy } from "@/engine/reactiveEnergy";
import { playbackClock } from "@/engine/playbackClock";
import { audioPause, audioPlay, audioSeek } from "@/services/tauriApi";
import {
  BLACK_KEYS,
  PIANO_KEYS,
  WHITE_KEYS,
  getKeyDisplayLabel,
  getKeySplitX,
  getNoteBaseName,
  getRangeBoundsX,
} from "@/engine/pianoLayout";
import { getQwertyLabelForMidi } from "@/engine/qwertyLayout";

const C_WHITE_INDICES = [2, 9, 16, 23, 30, 37, 44, 51];

/**
 * Enforces the exact [0..52] x [0..100] normalized orthographic coordinate space
 * regardless of window resize or canvas aspect ratio changes.
 */
function StageCameraLock() {
  const { camera, size } = useThree();

  useLayoutEffect(() => {
    if (camera instanceof THREE.OrthographicCamera) {
      camera.left = 0;
      camera.right = 52;
      camera.top = 100;
      camera.bottom = 0;
      camera.near = -10;
      camera.far = 50;
      camera.position.set(0, 0, 10);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
    }
  }, [camera, size]);

  return null;
}

/**
 * Vertical octave divider lanes extending across the waterfall with dual-contrast backing over images
 */
const OctaveDividersInner: React.FC = () => {
  const backdrop = useThemeStore((s) => s.backdrop);
  const globalBackdrop = useThemeStore((s) => s.globalGraphics.backdrop);
  const hasPieceOverride = useThemeStore(
    (s) => s.pieceGraphics !== null && s.pieceGraphics.enabled
  );
  const backgroundImages = useBackgroundStore((s) => s.images);
  const getImageAssetUrl = useBackgroundStore((s) => s.getImageAssetUrl);
  const { size } = useThree();

  const meshRef = useRef<THREE.InstancedMesh>(null);
  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const geometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const material = useMemo(
    () => createDualContrastGuideMaterial("vertical", 0.085, 0.0),
    []
  );

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  const isImageActive = useMemo(() => {
    if (backdrop.mode !== "image") return false;
    if (getImageAssetUrl(backdrop.imageFile)) return true;
    if (hasPieceOverride && globalBackdrop.mode === "image") {
      return Boolean(getImageAssetUrl(globalBackdrop.imageFile));
    }
    return false;
  }, [
    backdrop,
    globalBackdrop,
    hasPieceOverride,
    backgroundImages,
    getImageAssetUrl,
  ]);

  useEffect(() => {
    material.uniforms.uCoreAlpha.value = isImageActive ? 0.2 : 0.085;
    material.uniforms.uShadowAlpha.value = isImageActive ? 0.45 : 0.0;
  }, [isImageActive, material]);

  useLayoutEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    const lineWidth = (6.0 / Math.max(1, size.width)) * 52;
    for (let i = 0; i < C_WHITE_INDICES.length; i++) {
      tempObject.position.set(C_WHITE_INDICES[i], 59, 0.05);
      tempObject.scale.set(lineWidth, 82, 1);
      tempObject.updateMatrix();
      mesh.setMatrixAt(i, tempObject.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }, [size.width, tempObject]);

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, C_WHITE_INDICES.length]}
      frustumCulled={false}
    />
  );
};

const OctaveDividers: React.FC = () => {
  const showOctaveGuides = useThemeStore((s) => s.showOctaveGuides);
  if (!showOctaveGuides) return null;
  return <OctaveDividersInner />;
};

/**
 * Visual split-by-pitch line across the waterfall when split mode is active
 */
const SplitPointGuide: React.FC = () => {
  const useSplitPoint = usePlaybackStore((s) => s.useSplitPoint);
  const splitPointMidi = usePlaybackStore((s) => s.splitPointMidi);
  const rightHandColor = useThemeStore((s) => s.rightHandColor);
  const { size } = useThree();

  if (!useSplitPoint) return null;

  const splitX = getKeySplitX(splitPointMidi);
  const lineWidth = (2.0 / Math.max(1, size.width)) * 52;

  return (
    <group position={[0, 0, 0.4]}>
      <mesh position={[splitX, 59, 0]}>
        <planeGeometry args={[lineWidth, 82]} />
        <meshBasicMaterial
          color={rightHandColor}
          transparent
          opacity={0.4}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
};

const ATMOSPHERE_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const GLOW_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uLeftColor;
uniform vec3 uRightColor;
uniform float uTime;
uniform float uFlowPhase;
uniform float uEnergy;
uniform float uBassEnergy;
uniform float uCenterX;
uniform sampler2D uKeyEnergyTex;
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
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += amp * noise2D(p);
    p = p * 2.03 + vec2(17.1, 9.7);
    amp *= 0.5;
  }
  return v;
}

void main() {
  // Wide aspect-ratio coordinates for sweeping horizontal smoke billows
  vec2 uv = vec2(vUv.x * 5.5, vUv.y * 2.1);

  // Animated domain-warp driven by cumulative uFlowPhase so curls never snap backward
  float warpX = fbm(uv * 1.15 + vec2(uFlowPhase * 0.36, -uFlowPhase * 0.27));
  float warpY = fbm(uv * 1.15 + vec2(-uFlowPhase * 0.31, uFlowPhase * 0.25) + vec2(5.2, 1.3));
  vec2 warpedUv = uv + vec2(warpX - 0.5, warpY - 0.5) * 1.65;

  // Two counter-drifting, rising smoke layers
  float n1 = fbm(warpedUv + vec2(uFlowPhase * 0.54, -uFlowPhase * 0.45));
  float n2 = fbm(warpedUv * 1.75 + vec2(-uFlowPhase * 0.43, -uFlowPhase * 0.34) + vec2(3.1, 5.4));
  float smoke = smoothstep(0.30, 0.80, n1 * 0.60 + n2 * 0.40);

  // Sample 104x1 smoothed per-key energy + hand color texture
  vec4 keyHit = texture2D(uKeyEnergyTex, vec2(vUv.x, 0.5));

  // Smooth vertical falloff from keybed (vUv.y = 0) to top (vUv.y = 1), swelling subtly on bass side
  float bassMask = smoothstep(0.65, 0.15, vUv.x);
  float bodyFalloff = pow(1.0 - vUv.y, mix(1.72, 1.44, uBassEnergy * bassMask));
  float bodyDensity = (0.05 + 0.95 * smoke) * bodyFalloff;
  bodyDensity *= 1.0 + keyHit.a * 0.85 * pow(1.0 - vUv.y, 1.15);

  // Localized horizontal focal lift tightly centered on the active playing region
  float focus = exp(-pow((vUv.x - uCenterX) * 5.5, 2.0));

  // Lively rippling horizon ridge right along the keybed edge
  float h1 = noise2D(vec2(vUv.x * 36.0 + uFlowPhase * 2.1, uFlowPhase * 0.55));
  float h2 = noise2D(vec2(vUv.x * 58.0 - uFlowPhase * 1.4, 2.7));
  float horizonNoise = 0.45 + 0.55 * (h1 * 0.6 + h2 * 0.4);
  float horizonLine = exp(-vUv.y * 26.0) * horizonNoise;
  horizonLine *= 1.0 + keyHit.a * 1.15;

  // Theme color gradient across the keyboard width, tinted locally by active keys
  vec3 themeCol = mix(uLeftColor, uRightColor, smoothstep(0.15, 0.85, vUv.x));
  themeCol = mix(themeCol, keyHit.rgb, keyHit.a * 0.68);
  vec3 deepCol = themeCol * 0.66;
  vec3 brightCol = mix(themeCol, vec3(1.0), 0.28);
  vec3 col = mix(
    deepCol,
    brightCol,
    clamp(horizonLine * 0.78 + smoke * 0.28 + focus * uEnergy * 0.06, 0.0, 1.0)
  );

  float bodyAlpha = bodyDensity * (0.40 + uEnergy * 0.06 + focus * uEnergy * 0.09);
  float lineAlpha = horizonLine * 0.54;
  float alpha = clamp(bodyAlpha + lineAlpha, 0.0, 0.84);

  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}
`;

const TOP_FADE_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uBgColor;
varying vec2 vUv;
void main() {
  float alpha = smoothstep(0.0, 1.0, vUv.y) * 0.92;
  gl_FragColor = vec4(uBgColor, alpha);
  #include <colorspace_fragment>
}
`;

const TopFadeOverlay: React.FC = () => {
  const bgColor = useThemeStore((s) => s.bgColor);

  const topFadeMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uBgColor: { value: new THREE.Color("#080a10") },
        },
        vertexShader: ATMOSPHERE_VERTEX_SHADER,
        fragmentShader: TOP_FADE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    []
  );

  useEffect(() => {
    topFadeMaterial.uniforms.uBgColor.value.set(bgColor);
  }, [bgColor, topFadeMaterial]);

  useEffect(() => {
    return () => {
      topFadeMaterial.dispose();
    };
  }, [topFadeMaterial]);

  return (
    <mesh position={[26, 96.25, 0.45]} material={topFadeMaterial}>
      <planeGeometry args={[52, 7.5]} />
    </mesh>
  );
};

const KEY_ENERGY_TEX_WIDTH = 416; // 8 texels per white key for sub-key alignment
const KEY_ENERGY_HALF_WIDTH_WHITE = 0.78;
const KEY_ENERGY_HALF_WIDTH_BLACK = 0.65;

/**
 * Active stage atmosphere: only mounted when backdrop != minimal or stage glow is enabled
 */
const StageAtmosphereActive: React.FC = () => {
  const stageGlowEnabled = useThemeStore((s) => s.stageGlowEnabled);
  const raysEnabled = useThemeStore((s) => s.vfx.rays);
  const backdrop = useThemeStore((s) => s.backdrop);
  const globalBackdrop = useThemeStore((s) => s.globalGraphics.backdrop);
  const hasPieceOverride = useThemeStore(
    (s) => s.pieceGraphics !== null && s.pieceGraphics.enabled
  );
  const bgColor = useThemeStore((s) => s.bgColor);
  const leftHandColor = useThemeStore((s) => s.leftHandColor);
  const rightHandColor = useThemeStore((s) => s.rightHandColor);
  const backgroundImages = useBackgroundStore((s) => s.images);
  const getImageAssetUrl = useBackgroundStore((s) => s.getImageAssetUrl);
  const { size } = useThree();

  const stageAspect = size.width / Math.max(1, size.height * 0.82);

  const leftThreeColor = useMemo(() => new THREE.Color(leftHandColor), []);
  const rightThreeColor = useMemo(() => new THREE.Color(rightHandColor), []);

  const { energyFloat, energyBytes, keyEnergyTex } = useMemo(() => {
    const eFloat = new Float32Array(KEY_ENERGY_TEX_WIDTH * 4);
    const eBytes = new Uint8Array(KEY_ENERGY_TEX_WIDTH * 4);
    const tex = new THREE.DataTexture(eBytes, KEY_ENERGY_TEX_WIDTH, 1, THREE.RGBAFormat);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    return { energyFloat: eFloat, energyBytes: eBytes, keyEnergyTex: tex };
  }, []);

  const proceduralMaterial = useMemo(() => createProceduralBackdropMaterial(), []);
  const imageMaterial = useMemo(() => createImageBackdropMaterial(), []);
  const raysMaterial = useMemo(
    () => createKeyRaysMaterial(keyEnergyTex),
    [keyEnergyTex]
  );

  const mistMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uLeftColor: { value: new THREE.Color("#a78bfa") },
          uRightColor: { value: new THREE.Color("#7dd3fc") },
          uTime: { value: 0 },
          uFlowPhase: { value: 0 },
          uEnergy: { value: 0 },
          uBassEnergy: { value: 0 },
          uCenterX: { value: 0.5 },
          uKeyEnergyTex: { value: keyEnergyTex },
        },
        vertexShader: ATMOSPHERE_VERTEX_SHADER,
        fragmentShader: GLOW_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    [keyEnergyTex]
  );

  const resolvedBackdrop = useMemo(() => {
    if (backdrop.mode === "image") {
      const primaryUrl = getImageAssetUrl(backdrop.imageFile);
      if (primaryUrl) {
        return { config: backdrop, assetUrl: primaryUrl };
      }

      if (hasPieceOverride) {
        if (globalBackdrop.mode === "image") {
          const globalUrl = getImageAssetUrl(globalBackdrop.imageFile);
          if (globalUrl) {
            return { config: globalBackdrop, assetUrl: globalUrl };
          }
        } else {
          return { config: globalBackdrop, assetUrl: null };
        }
      }

      return { config: DEFAULT_STAGE_BACKDROP, assetUrl: null };
    }

    return { config: backdrop, assetUrl: null };
  }, [
    backdrop,
    globalBackdrop,
    hasPieceOverride,
    backgroundImages,
    getImageAssetUrl,
  ]);

  const activeTextureRef = useRef<THREE.Texture | null>(null);
  const [loadedAssetUrl, setLoadedAssetUrl] = useState<string | null>(null);
  const [failedAssetUrl, setFailedAssetUrl] = useState<string | null>(null);

  useEffect(() => {
    const url = resolvedBackdrop.assetUrl;
    if (!url) {
      if (activeTextureRef.current) {
        activeTextureRef.current.dispose();
        activeTextureRef.current = null;
      }
      imageMaterial.uniforms.uTex.value = null;
      imageMaterial.uniforms.uHasTex.value = 0;
      setLoadedAssetUrl(null);
      setFailedAssetUrl(null);
      return;
    }

    let cancelled = false;
    setFailedAssetUrl(null);
    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin("anonymous");

    loader.load(
      url,
      (tex) => {
        if (cancelled) {
          tex.dispose();
          return;
        }
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.needsUpdate = true;

        const img = tex.image as
          | { naturalWidth?: number; naturalHeight?: number; width?: number; height?: number }
          | undefined;
        const w = img?.naturalWidth || img?.width || 16;
        const h = img?.naturalHeight || img?.height || 9;
        const imgAspect = w / Math.max(1, h);

        if (activeTextureRef.current && activeTextureRef.current !== tex) {
          activeTextureRef.current.dispose();
        }
        activeTextureRef.current = tex;

        imageMaterial.uniforms.uTex.value = tex;
        imageMaterial.uniforms.uHasTex.value = 1;
        imageMaterial.uniforms.uImageAspect.value = imgAspect;
        setLoadedAssetUrl(url);
        setFailedAssetUrl(null);
      },
      undefined,
      () => {
        if (cancelled) return;
        if (activeTextureRef.current) {
          activeTextureRef.current.dispose();
          activeTextureRef.current = null;
        }
        imageMaterial.uniforms.uTex.value = null;
        imageMaterial.uniforms.uHasTex.value = 0;
        setLoadedAssetUrl(null);
        setFailedAssetUrl(url);
      }
    );

    return () => {
      cancelled = true;
    };
  }, [resolvedBackdrop.assetUrl, imageMaterial]);

  const effectiveConfig =
    resolvedBackdrop.config.mode === "image" &&
    resolvedBackdrop.assetUrl !== null &&
    failedAssetUrl === resolvedBackdrop.assetUrl
      ? DEFAULT_STAGE_BACKDROP
      : resolvedBackdrop.config;

  const showImageMesh =
    effectiveConfig.mode === "image" &&
    resolvedBackdrop.assetUrl !== null &&
    loadedAssetUrl === resolvedBackdrop.assetUrl;
  const showProceduralMesh =
    effectiveConfig.mode === "preset" ||
    (effectiveConfig.mode === "image" && !showImageMesh);

  const backdropActiveRef = useRef(true);
  backdropActiveRef.current = effectiveConfig.mode !== "minimal";

  useEffect(() => {
    proceduralMaterial.uniforms.uPreset.value =
      BACKDROP_PRESET_INDEX[effectiveConfig.presetId];
    proceduralMaterial.uniforms.uStageAspect.value = stageAspect;

    imageMaterial.uniforms.uFrosted.value = effectiveConfig.filters.frosted;
    imageMaterial.uniforms.uInk.value = effectiveConfig.filters.ink;
    imageMaterial.uniforms.uDuotone.value = effectiveConfig.filters.duotone;
    imageMaterial.uniforms.uHalftone.value = effectiveConfig.filters.halftone;
    imageMaterial.uniforms.uPrism.value = effectiveConfig.filters.prism;
    imageMaterial.uniforms.uCrt.value = effectiveConfig.filters.crt;
    imageMaterial.uniforms.uDim.value = effectiveConfig.dim;
    imageMaterial.uniforms.uStageAspect.value = stageAspect;
  }, [
    effectiveConfig.presetId,
    effectiveConfig.filters.frosted,
    effectiveConfig.filters.ink,
    effectiveConfig.filters.duotone,
    effectiveConfig.filters.halftone,
    effectiveConfig.filters.prism,
    effectiveConfig.filters.crt,
    effectiveConfig.dim,
    stageAspect,
    proceduralMaterial,
    imageMaterial,
  ]);

  useEffect(() => {
    leftThreeColor.set(leftHandColor);
    rightThreeColor.set(rightHandColor);
    proceduralMaterial.uniforms.uLeftColor.value.set(leftHandColor);
    proceduralMaterial.uniforms.uRightColor.value.set(rightHandColor);
    imageMaterial.uniforms.uLeftColor.value.set(leftHandColor);
    imageMaterial.uniforms.uRightColor.value.set(rightHandColor);
    mistMaterial.uniforms.uLeftColor.value.set(leftHandColor);
    mistMaterial.uniforms.uRightColor.value.set(rightHandColor);
  }, [
    leftHandColor,
    rightHandColor,
    proceduralMaterial,
    imageMaterial,
    mistMaterial,
    leftThreeColor,
    rightThreeColor,
  ]);

  useEffect(() => {
    proceduralMaterial.uniforms.uBgColor.value.set(bgColor);
    imageMaterial.uniforms.uBgColor.value.set(bgColor);
  }, [bgColor, proceduralMaterial, imageMaterial]);

  useEffect(() => {
    return () => {
      if (activeTextureRef.current) {
        activeTextureRef.current.dispose();
        activeTextureRef.current = null;
      }
      proceduralMaterial.dispose();
      imageMaterial.dispose();
      raysMaterial.dispose();
      mistMaterial.dispose();
      keyEnergyTex.dispose();
    };
  }, [
    proceduralMaterial,
    imageMaterial,
    raysMaterial,
    mistMaterial,
    keyEnergyTex,
  ]);

  useFrame((state, delta) => {
    const backdropActive = backdropActiveRef.current;
    if (!stageGlowEnabled && !raysEnabled && !backdropActive) return;

    const reactiveEnabled = useThemeStore.getState().reactiveBackdropEnabled;
    const sig = reactiveEnergy.update(delta, reactiveEnabled);

    if (backdropActive) {
      proceduralMaterial.uniforms.uTime.value = state.clock.elapsedTime;
      proceduralMaterial.uniforms.uFlowPhase.value = sig.flowPhase;
      proceduralMaterial.uniforms.uEnergy.value = sig.energy;
      proceduralMaterial.uniforms.uBassEnergy.value = sig.bassEnergy;
      proceduralMaterial.uniforms.uCenterX.value = sig.centerX;

      const targetReactive = reactiveEnabled ? 1 : 0;
      const prevReactive = imageMaterial.uniforms.uReactive.value as number;
      const reactiveLerp = 1 - Math.exp(-Math.min(0.05, delta) * 6.0);
      imageMaterial.uniforms.uReactive.value =
        prevReactive + (targetReactive - prevReactive) * reactiveLerp;

      imageMaterial.uniforms.uTime.value = state.clock.elapsedTime;
      imageMaterial.uniforms.uFlowPhase.value = sig.flowPhase;
      imageMaterial.uniforms.uEnergy.value = sig.energy;
      imageMaterial.uniforms.uBassEnergy.value = sig.bassEnergy;
      imageMaterial.uniforms.uCenterX.value = sig.centerX;
    }

    if (stageGlowEnabled) {
      mistMaterial.uniforms.uTime.value = state.clock.elapsedTime;
      mistMaterial.uniforms.uFlowPhase.value = sig.flowPhase;
      mistMaterial.uniforms.uEnergy.value = sig.energy;
      mistMaterial.uniforms.uBassEnergy.value = sig.bassEnergy;
      mistMaterial.uniforms.uCenterX.value = sig.centerX;
    }

    if (!stageGlowEnabled && !raysEnabled) return;

    const decay = Math.exp(-Math.min(0.1, delta) * 7.5);
    for (let i = 0; i < KEY_ENERGY_TEX_WIDTH; i++) {
      energyFloat[i * 4 + 3] *= decay;
    }

    if (stageGlowEnabled || raysEnabled) {
      for (let k = 0; k < 88; k++) {
        const hand = activeNotes.getHand(k);
        if (hand === 0) continue;

        const vel = activeNotes.getVelocity(k);
        const col = hand === 2 ? leftThreeColor : rightThreeColor;
        const key = PIANO_KEYS[k];
        const centerX = key.centerX;
        const halfWidth = key.isBlack
          ? KEY_ENERGY_HALF_WIDTH_BLACK
          : KEY_ENERGY_HALF_WIDTH_WHITE;
        const peakEnergy = 0.45 + 0.55 * vel;

        const minBucket = Math.max(
          0,
          Math.floor(((centerX - halfWidth) / 52) * KEY_ENERGY_TEX_WIDTH - 0.5)
        );
        const maxBucket = Math.min(
          KEY_ENERGY_TEX_WIDTH - 1,
          Math.ceil(((centerX + halfWidth) / 52) * KEY_ENERGY_TEX_WIDTH - 0.5)
        );

        for (let b = minBucket; b <= maxBucket; b++) {
          const texelX = ((b + 0.5) / KEY_ENERGY_TEX_WIDTH) * 52;
          const t = Math.abs(texelX - centerX) / halfWidth;
          if (t >= 1) continue;
          const weight = 1 - t * t * (3 - 2 * t);
          const energy = weight * peakEnergy;
          const idx = b * 4;
          if (energy > energyFloat[idx + 3]) {
            energyFloat[idx] = col.r;
            energyFloat[idx + 1] = col.g;
            energyFloat[idx + 2] = col.b;
            energyFloat[idx + 3] = energy;
          }
        }
      }
    }

    for (let i = 0; i < KEY_ENERGY_TEX_WIDTH * 4; i++) {
      energyBytes[i] = Math.min(255, Math.max(0, Math.round(energyFloat[i] * 255)));
    }
    keyEnergyTex.needsUpdate = true;
  });

  return (
    <group>
      {/* Single-pass Backdrop behind waterfall & library (z = 0.01) */}
      {showImageMesh && (
        <mesh position={[26, 59.0, 0.01]} material={imageMaterial}>
          <planeGeometry args={[52, 82.0]} />
        </mesh>
      )}
      {showProceduralMesh && (
        <mesh position={[26, 59.0, 0.01]} material={proceduralMaterial}>
          <planeGeometry args={[52, 82.0]} />
        </mesh>
      )}

      {/* Subtle additive rising key rays across lower waterfall (z = 0.07) */}
      {raysEnabled && (
        <mesh position={[26, 39.0, 0.07]} material={raysMaterial}>
          <planeGeometry args={[52, 42.0]} />
        </mesh>
      )}

      {/* Full-width drifting theme smoke mist above piano (z = 0.08) */}
      {stageGlowEnabled && (
        <mesh position={[26, 24.0, 0.08]} material={mistMaterial}>
          <planeGeometry args={[52, 12.0]} />
        </mesh>
      )}

    </group>
  );
};

/**
 * Stage atmosphere wrapper: avoids compiling backdrop & glow shaders in minimal mode
 */
const StageAtmosphere: React.FC = () => {
  const stageGlowEnabled = useThemeStore((s) => s.stageGlowEnabled);
  const raysEnabled = useThemeStore((s) => s.vfx.rays);
  const backdrop = useThemeStore((s) => s.backdrop);
  const viewMode = useViewStore((s) => s.viewMode);

  const needsAtmosphere =
    stageGlowEnabled || raysEnabled || backdrop.mode !== "minimal";

  return (
    <group>
      {needsAtmosphere && <StageAtmosphereActive />}
      {viewMode !== "home" && <TopFadeOverlay />}
    </group>
  );
};

/**
 * Translucent obsidian veils and hairline brackets framing the active hardware MIDI range
 */
const ActiveRangeVeils: React.FC = () => {
  const leftVeilRef = useRef<THREE.Mesh>(null);
  const rightVeilRef = useRef<THREE.Mesh>(null);
  const leftLineRef = useRef<THREE.Mesh>(null);
  const rightLineRef = useRef<THREE.Mesh>(null);

  const currentLeftRef = useRef<number>(0);
  const currentRightRef = useRef<number>(52);

  useFrame((_, delta) => {
    const { minMidi, keyCount, dimOutOfRange } = useMidiStore.getState();
    const { viewMode } = useViewStore.getState();
    const isRangeActive = viewMode !== "home" && dimOutOfRange && keyCount < 88;
    const maxMidi = Math.min(108, minMidi + keyCount - 1);

    const bounds = isRangeActive ? getRangeBoundsX(minMidi, maxMidi) : null;
    const targetLeft = bounds ? bounds.leftX : 0;
    const targetRight = bounds ? bounds.rightX : 52;

    const alpha = Math.min(1, 14 * delta);
    currentLeftRef.current += (targetLeft - currentLeftRef.current) * alpha;
    currentRightRef.current += (targetRight - currentRightRef.current) * alpha;

    const leftX = currentLeftRef.current;
    const rightX = currentRightRef.current;

    if (leftVeilRef.current) {
      const w = Math.max(0, leftX);
      leftVeilRef.current.visible = w > 0.01;
      leftVeilRef.current.position.x = w / 2;
      leftVeilRef.current.scale.x = Math.max(0.0001, w);
    }

    if (rightVeilRef.current) {
      const w = Math.max(0, 52 - rightX);
      rightVeilRef.current.visible = w > 0.01;
      rightVeilRef.current.position.x = rightX + w / 2;
      rightVeilRef.current.scale.x = Math.max(0.0001, w);
    }

    if (leftLineRef.current) {
      leftLineRef.current.visible = isRangeActive && leftX > 0.01;
      leftLineRef.current.position.x = leftX;
    }

    if (rightLineRef.current) {
      rightLineRef.current.visible = isRangeActive && rightX < 51.99;
      rightLineRef.current.position.x = rightX;
    }
  });

  return (
    <group>
      <mesh ref={leftVeilRef} position={[0, 59, 0.55]} visible={false}>
        <planeGeometry args={[1, 82]} />
        <meshBasicMaterial
          color="#09090b"
          transparent
          opacity={0.52}
          depthWrite={false}
        />
      </mesh>
      <mesh ref={rightVeilRef} position={[52, 59, 0.55]} visible={false}>
        <planeGeometry args={[1, 82]} />
        <meshBasicMaterial
          color="#09090b"
          transparent
          opacity={0.52}
          depthWrite={false}
        />
      </mesh>
      <mesh ref={leftLineRef} position={[0, 59, 0.6]} visible={false}>
        <planeGeometry args={[0.07, 82]} />
        <meshBasicMaterial
          color="#f5c26b"
          transparent
          opacity={0.28}
          depthWrite={false}
        />
      </mesh>
      <mesh ref={rightLineRef} position={[52, 59, 0.6]} visible={false}>
        <planeGeometry args={[0.07, 82]} />
        <meshBasicMaterial
          color="#f5c26b"
          transparent
          opacity={0.28}
          depthWrite={false}
        />
      </mesh>
    </group>
  );
};

export const PianoStage: React.FC = () => {
  const showKeyLabels = useThemeStore((s) => s.showKeyLabels);
  const noteNaming = useThemeStore((s) => s.noteNaming);
  const qwertyPlayEnabled = useThemeStore((s) => s.qwertyPlayEnabled);
  const qwertyBaseMidi = useThemeStore((s) => s.qwertyBaseMidi);
  const bgColor = useThemeStore((s) => s.bgColor);
  const viewMode = useViewStore((s) => s.viewMode);
  const minMidi = useMidiStore((s) => s.minMidi);
  const keyCount = useMidiStore((s) => s.keyCount);
  const dimOutOfRange = useMidiStore((s) => s.dimOutOfRange);
  const isRangeActive = viewMode !== "home" && dimOutOfRange && keyCount < 88;
  const maxMidi = Math.min(108, minMidi + keyCount - 1);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    let isScrubbing = false;
    let wasPlaying = false;
    let targetSec = 0;
    let currentSec = 0;
    let lastWheelMs = 0;
    let lastFrameMs = 0;
    let rafId: number | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const commitScrub = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (!isScrubbing) return;

      const state = usePlaybackStore.getState();
      const duration = state.durationSec;
      const finalSec = Math.max(0, Math.min(duration, targetSec));
      const shouldResume = wasPlaying;

      isScrubbing = false;
      wasPlaying = false;

      state.setDisplayTimeSec(finalSec);
      playbackClock.seekLocal(finalSec);

      void (async () => {
        try {
          await audioSeek(finalSec).catch(() => {});
          if (shouldResume && usePlaybackStore.getState().isPlaying) {
            await audioPlay().catch(() => {});
          }
        } finally {
          playbackClock.seekLocal(finalSec);
          playbackClock.setScrubbing(false);
        }
      })();
    };

    const scheduleCommit = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimer = null;
        const sinceLastWheel = performance.now() - lastWheelMs;
        if (sinceLastWheel >= 140 && Math.abs(targetSec - currentSec) < 0.03) {
          commitScrub();
        } else {
          scheduleCommit();
        }
      }, 150);
    };

    const step = (now: number) => {
      if (!isScrubbing) return;
      if (useViewStore.getState().viewMode !== "song") {
        commitScrub();
        return;
      }

      const dtSec = Math.min(0.05, Math.max(0, (now - lastFrameMs) / 1000));
      lastFrameMs = now;

      const alpha = 1 - Math.exp(-20 * dtSec);
      currentSec += (targetSec - currentSec) * alpha;
      if (Math.abs(targetSec - currentSec) < 0.005) {
        currentSec = targetSec;
      }

      usePlaybackStore.getState().setDisplayTimeSec(currentSec);
      playbackClock.seekLocal(currentSec);

      if (currentSec !== targetSec || performance.now() - lastWheelMs < 150) {
        rafId = requestAnimationFrame(step);
      } else {
        rafId = null;
      }
    };

    const handleWheel = (e: WheelEvent) => {
      if (useViewStore.getState().viewMode !== "song") return;
      const state = usePlaybackStore.getState();
      const duration = state.durationSec;
      if (duration <= 0) return;

      if (document.querySelector('[role="dialog"]')) return;

      let dx = e.deltaX;
      let dy = e.deltaY;
      if (e.deltaMode === 1) {
        dx *= 16;
        dy *= 16;
      } else if (e.deltaMode === 2) {
        dx *= 400;
        dy *= 400;
      }

      // Horizontal right (+dx) or vertical wheel up / trackpad pull-down (-dy) advances forward
      const rawDelta = Math.abs(dx) > Math.abs(dy) ? dx : -dy;
      if (Math.abs(rawDelta) < 0.01) return;

      e.preventDefault();

      if (!isScrubbing) {
        cancelCountIn();
        isScrubbing = true;
        wasPlaying = state.isPlaying;
        currentSec = playbackClock.getTime();
        targetSec = currentSec;
        lastFrameMs = performance.now();
        playbackClock.setScrubbing(true);
        if (wasPlaying) {
          audioPause().catch(() => {});
        }
      }

      const secPerPixel = Math.min(0.12, Math.max(0.025, duration * 0.0002));
      targetSec = Math.max(0, Math.min(duration, targetSec + rawDelta * secPerPixel));
      lastWheelMs = performance.now();

      if (rafId === null) {
        lastFrameMs = performance.now();
        rafId = requestAnimationFrame(step);
      }

      scheduleCommit();
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", handleWheel);
      commitScrub();
    };
  }, []);

  return (
    <div
      ref={stageRef}
      className="relative w-full h-full overflow-hidden select-none transition-colors duration-500"
      style={{ backgroundColor: bgColor }}
    >
      {/* 3D WebGL Canvas */}
      <Canvas
        className="w-full h-full"
        orthographic
        dpr={[1, 1.5]}
        gl={{
          antialias: false,
          alpha: false,
          depth: false,
          stencil: false,
          powerPreference: "high-performance",
        }}
        camera={{
          left: 0,
          right: 52,
          top: 100,
          bottom: 0,
          near: -10,
          far: 50,
          position: [0, 0, 10],
          manual: true,
        }}
        style={{ background: bgColor }}
      >
        <StageCameraLock />

        {/* Subtle Octave Dividers & Measure Lines in Waterfall Zone */}
        <OctaveDividers />
        <MeasureLines />

        {/* Piece-Mode Stage Atmosphere (Keybed Glow & Top-Edge Fade) */}
        <StageAtmosphere />

        {/* Visual Split-by-Pitch Line */}
        <SplitPointGuide />

        {/* Active Hardware MIDI Range Veils & Boundary Brackets */}
        <ActiveRangeVeils />

        {/* Pressed-Key Vertical God-Ray Highlights */}
        <NoteHighlight />

        {/* Instanced Waterfall Notes */}
        <FallingNotes />

        {/* WebGL Texture-Atlas Falling-Note Labels (0 extra canvas) */}
        <NoteLabelsOverlay />

        {/* List Mode Hover Preview Driver for the Bottom Piano */}
        <ListPreviewDriver />

        {/* Instanced Hit-Glow Strips & Velocity Particles */}
        <HitEffects />

        {/* 88-Key Instanced Piano Keyboard */}
        <PianoKeyboard />

        {/* Dev-only R3F Performance Overlay (Ctrl+Shift+P or ?perf=1) */}
        {StagePerfOverlay && (
          <Suspense fallback={null}>
            <StagePerfOverlay />
          </Suspense>
        )}
      </Canvas>

      {/* Crisp Key Labels across all 88 keys */}
      {showKeyLabels && (
        <>
          {/* 52 White Key Labels resting cleanly above the ivory front bevel */}
          <div className="absolute bottom-[1.35%] left-0 right-0 h-5 pointer-events-none select-none z-10">
            {WHITE_KEYS.map((key) => {
              const isC = key.pitchClass === 0;
              const isMiddleC = key.midi === 60;
              const isDimmed = isRangeActive && (key.midi < minMidi || key.midi > maxMidi);
              const sizeClass =
                noteNaming === "solfege"
                  ? isMiddleC
                    ? "text-[10.5px] text-zinc-950 font-extrabold"
                    : isC
                      ? "text-[10px] text-zinc-950 font-bold"
                      : "text-[9px] text-zinc-800 font-bold"
                  : isMiddleC
                    ? "text-[12.5px] text-zinc-950 font-extrabold"
                    : isC
                      ? "text-[12px] text-zinc-950 font-bold"
                      : "text-[11px] text-zinc-800 font-bold";
              return (
                <span
                  key={key.midi}
                  className={`absolute bottom-0 font-sans -translate-x-1/2 leading-none tracking-tight transition-opacity ${
                    isDimmed ? "opacity-20 " : ""
                  }${sizeClass}`}
                  style={{
                    left: `${(key.centerX / 52) * 100}%`,
                  }}
                >
                  {getKeyDisplayLabel(key.midi, noteNaming)}
                </span>
              );
            })}
          </div>

          {/* 36 Black Key Sharp Labels with crisp superscript # (compact strip avoids full-screen layer) */}
          <div className="hidden lg:block absolute bottom-[7.6%] left-0 right-0 h-4 pointer-events-none select-none z-10">
            {BLACK_KEYS.map((key) => {
              const baseName = getNoteBaseName(key.midi, noteNaming);
              const isDimmed = isRangeActive && (key.midi < minMidi || key.midi > maxMidi);
              return (
                <span
                  key={key.midi}
                  className={`absolute bottom-0 -translate-x-1/2 inline-flex items-start font-sans font-bold leading-none text-white/95 [text-shadow:0_1px_2px_rgba(0,0,0,0.95)] transition-opacity ${
                    noteNaming === "solfege" ? "text-[7.5px] tracking-tighter" : "text-[9.5px]"
                  } ${isDimmed ? "opacity-20" : ""}`}
                  style={{
                    left: `${(key.centerX / 52) * 100}%`,
                  }}
                >
                  <span>{baseName}</span>
                  <span
                    className={`font-bold opacity-85 -mt-[1px] ml-[0.5px] ${
                      noteNaming === "solfege" ? "text-[6px]" : "text-[7.5px]"
                    }`}
                  >
                    #
                  </span>
                </span>
              );
            })}
          </div>
        </>
      )}

      {/* QWERTY Keycap Hints above Piano Key Labels (compact strips avoid full-screen layer) */}
      {qwertyPlayEnabled && (
        <>
          <div
            className={`absolute left-0 right-0 h-5 pointer-events-none select-none z-10 ${
              showKeyLabels ? "bottom-[4.5%]" : "bottom-[1.8%]"
            }`}
          >
            {WHITE_KEYS.map((key) => {
              const qwertyLabel = getQwertyLabelForMidi(key.midi, qwertyBaseMidi);
              if (!qwertyLabel) return null;
              const isDimmed = isRangeActive && (key.midi < minMidi || key.midi > maxMidi);
              const isAnchor =
                key.midi === qwertyBaseMidi || key.midi === qwertyBaseMidi + 12;
              return (
                <span
                  key={`qwerty-w-${key.midi}`}
                  className={`absolute bottom-0 -translate-x-1/2 inline-flex items-center justify-center min-w-[17px] h-[17px] px-[3px] rounded-[4px] font-mono text-[10.5px] font-bold leading-none border shadow-[0_1px_0_rgba(255,255,255,0.6)] transition-opacity ${
                    isAnchor
                      ? "bg-emerald-600/24 border-emerald-700/45 text-emerald-950"
                      : "bg-zinc-900/[0.16] border-zinc-900/30 text-zinc-950"
                  } ${isDimmed ? "opacity-20" : ""}`}
                  style={{
                    left: `${(key.centerX / 52) * 100}%`,
                  }}
                >
                  {qwertyLabel}
                </span>
              );
            })}
          </div>

          <div
            className={`absolute left-0 right-0 h-5 pointer-events-none select-none z-10 ${
              showKeyLabels ? "bottom-[10.8%]" : "bottom-[8.0%]"
            }`}
          >
            {BLACK_KEYS.map((key) => {
              const qwertyLabel = getQwertyLabelForMidi(key.midi, qwertyBaseMidi);
              if (!qwertyLabel) return null;
              const isDimmed = isRangeActive && (key.midi < minMidi || key.midi > maxMidi);
              return (
                <span
                  key={`qwerty-b-${key.midi}`}
                  className={`absolute bottom-0 -translate-x-1/2 inline-flex items-center justify-center min-w-[15px] h-[16px] px-[2.5px] rounded-[3.5px] font-mono text-[9.5px] font-bold leading-none bg-white/[0.20] border border-white/35 text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.95)] transition-opacity ${
                    isDimmed ? "opacity-20" : ""
                  }`}
                  style={{
                    left: `${(key.centerX / 52) * 100}%`,
                  }}
                >
                  {qwertyLabel}
                </span>
              );
            })}
          </div>
        </>
      )}

      {/* Centered Count-In Beat Overlay */}
      <CountInOverlay />

      {/* Interactive Piano Pointer Overlay (Bottom 18% hit-testing) */}
      <PianoPointerOverlay />
    </div>
  );
};
