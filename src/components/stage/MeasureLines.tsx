import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useLibraryStore } from "@/stores/useLibraryStore";
import { useThemeStore } from "@/stores/useThemeStore";
import { useViewStore } from "@/stores/useViewStore";
import { useBackgroundStore } from "@/stores/useBackgroundStore";
import { parseBackdropConfig } from "@/types/backdrop";
import { playbackClock } from "@/engine/playbackClock";

const MAX_VISIBLE_MEASURES = 128;
// 1 line + up to 4 digits per visible measure (supports up to bar 9999) in a single draw call
const MAX_INSTANCES = MAX_VISIBLE_MEASURES * 5;

const ATLAS_COLS = 10;
const CELL_W = 48;
const CELL_H = 64;

function findFirstMeasureIndex(times: number[], targetSec: number): number {
  let low = 0;
  let high = times.length - 1;
  let result = times.length;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (times[mid] >= targetSec) {
      result = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  return result;
}

/**
 * Compact 480x64 (~120 KB) 10-digit texture atlas ('0'..'9') with soft dark halo
 * for crisp measure numbers over both dark and custom image backdrops.
 */
function createDigitAtlas(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_COLS * CELL_W;
  canvas.height = CELL_H;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    ctx.font = "700 44px ui-sans-serif, system-ui, -apple-system, sans-serif";
    ctx.strokeStyle = "rgba(9, 9, 11, 0.78)";
    ctx.lineWidth = 7.5;
    ctx.fillStyle = "rgba(255, 255, 255, 1.0)";

    for (let d = 0; d < 10; d++) {
      const cx = d * CELL_W + CELL_W * 0.5;
      const cy = CELL_H * 0.52;
      const ch = String(d);
      ctx.strokeText(ch, cx, cy);
      ctx.fillText(ch, cx, cy);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

const MEASURE_VERTEX_SHADER = /* glsl */ `
attribute float aGlyph;
attribute float aAlpha;

varying vec2 vUv;
varying float vGlyph;
varying float vAlpha;

void main() {
  vUv = uv;
  vGlyph = aGlyph;
  vAlpha = aAlpha;

  vec4 mvPosition = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  gl_Position = projectionMatrix * modelViewMatrix * mvPosition;
}
`;

const MEASURE_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uDigitAtlas;
uniform float uCoreAlpha;
uniform float uShadowAlpha;
uniform float uLabelAlpha;

varying vec2 vUv;
varying float vGlyph;
varying float vAlpha;

void main() {
  if (vGlyph < -0.5) {
    // Horizontal dual-contrast measure line
    float dist = abs(vUv.y - 0.5) * 2.0;
    float aa = max(fwidth(dist), 0.12);
    float core = 1.0 - smoothstep(0.14 - aa * 0.5, 0.14 + aa * 0.5, dist);
    float shadow = exp(-dist * dist * 5.5);
    float sAlpha = shadow * uShadowAlpha * (1.0 - core);
    float cAlpha = core * uCoreAlpha;
    float alpha = clamp(cAlpha + sAlpha, 0.0, 1.0) * vAlpha;
    vec3 col = alpha > 0.0001 ? vec3(cAlpha / max(cAlpha + sAlpha, 0.0001)) : vec3(0.0);
    gl_FragColor = vec4(col, alpha);
  } else {
    // Measure number digit glyph from 10x1 atlas
    float idx = floor(vGlyph + 0.5);
    vec2 cellUv = vec2(mix(0.02, 0.98, vUv.x), mix(0.02, 0.98, vUv.y));
    vec2 atlasUv = vec2((idx + cellUv.x) / 10.0, cellUv.y);
    vec4 texel = texture2D(uDigitAtlas, atlasUv, -0.5);
    float alpha = texel.a * uLabelAlpha * vAlpha;
    if (alpha < 0.005) discard;
    gl_FragColor = vec4(texel.rgb, alpha);
  }
  #include <colorspace_fragment>
}
`;

/**
 * Instanced horizontal measure/bar lines + subtle left-edge measure numbers
 * rendered together in a single WebGL draw call, synchronized to playbackClock.
 */
const MeasureLinesInner: React.FC = () => {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const digitBuf = useMemo(() => new Int8Array(6), []);

  const glyphArray = useMemo(() => new Float32Array(MAX_INSTANCES), []);
  const alphaArray = useMemo(() => new Float32Array(MAX_INSTANCES), []);

  const glyphAttr = useMemo(() => {
    const attr = new THREE.InstancedBufferAttribute(glyphArray, 1);
    attr.setUsage(THREE.DynamicDrawUsage);
    return attr;
  }, [glyphArray]);

  const alphaAttr = useMemo(() => {
    const attr = new THREE.InstancedBufferAttribute(alphaArray, 1);
    attr.setUsage(THREE.DynamicDrawUsage);
    return attr;
  }, [alphaArray]);

  const geometry = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.setAttribute("aGlyph", glyphAttr);
    geo.setAttribute("aAlpha", alphaAttr);
    return geo;
  }, [glyphAttr, alphaAttr]);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uDigitAtlas: { value: null as THREE.Texture | null },
          uCoreAlpha: { value: 0.1 },
          uShadowAlpha: { value: 0.0 },
          uLabelAlpha: { value: 0.34 },
        },
        vertexShader: MEASURE_VERTEX_SHADER,
        fragmentShader: MEASURE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    []
  );

  const viewMode = useViewStore((s) => s.viewMode);
  const globalBackdrop = useThemeStore((s) => s.globalBackdrop);
  const backgroundJson = useLibraryStore(
    (s) => s.activeSongSettings?.backgroundJson
  );
  const backgroundImages = useBackgroundStore((s) => s.images);
  const getImageAssetUrl = useBackgroundStore((s) => s.getImageAssetUrl);

  const isImageActive = useMemo(() => {
    const songBackdrop =
      viewMode === "song" ? parseBackdropConfig(backgroundJson) : null;
    const primary = songBackdrop ?? globalBackdrop;
    if (primary.mode !== "image") return false;
    if (getImageAssetUrl(primary.imageFile)) return true;
    if (songBackdrop && globalBackdrop.mode === "image") {
      return Boolean(getImageAssetUrl(globalBackdrop.imageFile));
    }
    return false;
  }, [
    viewMode,
    backgroundJson,
    globalBackdrop,
    backgroundImages,
    getImageAssetUrl,
  ]);

  useEffect(() => {
    material.uniforms.uCoreAlpha.value = isImageActive ? 0.2 : 0.1;
    material.uniforms.uShadowAlpha.value = isImageActive ? 0.45 : 0.0;
    material.uniforms.uLabelAlpha.value = isImageActive ? 0.52 : 0.34;
  }, [isImageActive, material]);

  useEffect(() => {
    const tex = createDigitAtlas();
    material.uniforms.uDigitAtlas.value = tex;
    return () => {
      if (material.uniforms.uDigitAtlas.value === tex) {
        material.uniforms.uDigitAtlas.value = null;
      }
      tex.dispose();
      const img = tex.image as HTMLCanvasElement | undefined;
      if (img) {
        img.width = 0;
        img.height = 0;
      }
    };
  }, [material]);

  useEffect(() => {
    if (meshRef.current) {
      meshRef.current.count = 0;
    }
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame(({ size }) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const currentView = useViewStore.getState().viewMode;
    const { showMeasureLines, lookaheadSec } = useThemeStore.getState();
    const measureTimes = useLibraryStore.getState().activeSong?.measureTimesSec;

    if (
      currentView !== "song" ||
      !showMeasureLines ||
      !measureTimes ||
      measureTimes.length === 0
    ) {
      if (mesh.count > 0) {
        mesh.count = 0;
        mesh.instanceMatrix.needsUpdate = true;
      }
      return;
    }

    const now = playbackClock.getTime();
    const safeLookahead = Math.max(0.5, lookaheadSec);
    const pixelsPerSec = 82 / safeLookahead;
    const windowEnd = now + safeLookahead;

    const cssW = Math.max(1, size.width);
    const cssH = Math.max(1, size.height);
    const pxPerWorldX = cssW / 52;
    const pxPerWorldY = cssH / 100;

    const lineHeight = 6.0 / pxPerWorldY;
    const digitPxH = 12.5;
    const digitPxW = digitPxH * (CELL_W / CELL_H);
    const digitStepPx = 7.4;
    const digitWorldW = digitPxW / pxPerWorldX;
    const digitWorldH = digitPxH / pxPerWorldY;
    const digitStepWorldX = digitStepPx / pxPerWorldX;
    const digitStartWorldX = (10 + digitPxW * 0.5) / pxPerWorldX;
    const digitOffsetY = (digitPxH * 0.5 + 3.5) / pxPerWorldY;

    const startIdx = findFirstMeasureIndex(measureTimes, now);
    let instanceCount = 0;
    let measuresDrawn = 0;

    for (
      let i = startIdx;
      i < measureTimes.length &&
      measuresDrawn < MAX_VISIBLE_MEASURES &&
      instanceCount < MAX_INSTANCES;
      i++
    ) {
      const t = measureTimes[i];
      if (t > windowEnd) break;

      const y = 18 + (t - now) * pixelsPerSec;

      // 1. Horizontal measure line instance
      tempObject.position.set(26, y, 0.06);
      tempObject.scale.set(52, lineHeight, 1);
      tempObject.updateMatrix();
      mesh.setMatrixAt(instanceCount, tempObject.matrix);
      glyphArray[instanceCount] = -1.0;
      alphaArray[instanceCount] = 1.0;
      instanceCount++;
      measuresDrawn++;

      // 2. Measure number digits resting just above the line on the far left
      const labelY = y + digitOffsetY;
      const distFromTopPx = (100 - labelY) * pxPerWorldY;
      const distFromBottomPx = (y - 18) * pxPerWorldY;
      const edgeFade =
        Math.min(1, Math.max(0, distFromTopPx / 28)) *
        Math.min(1, Math.max(0, distFromBottomPx / 10));

      if (edgeFade > 0.02) {
        let n = i + 1;
        let digitCount = 0;
        while (n > 0 && digitCount < digitBuf.length) {
          digitBuf[digitCount++] = n % 10;
          n = Math.floor(n / 10);
        }

        for (let d = 0; d < digitCount && instanceCount < MAX_INSTANCES; d++) {
          const digit = digitBuf[digitCount - 1 - d];
          tempObject.position.set(
            digitStartWorldX + d * digitStepWorldX,
            labelY,
            0.06
          );
          tempObject.scale.set(digitWorldW, digitWorldH, 1);
          tempObject.updateMatrix();
          mesh.setMatrixAt(instanceCount, tempObject.matrix);
          glyphArray[instanceCount] = digit;
          alphaArray[instanceCount] = edgeFade;
          instanceCount++;
        }
      }
    }

    if (instanceCount > 0 || mesh.count > 0) {
      mesh.count = instanceCount;
      mesh.instanceMatrix.needsUpdate = true;
      if (instanceCount > 0) {
        glyphAttr.needsUpdate = true;
        alphaAttr.needsUpdate = true;
      }
    }
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, MAX_INSTANCES]}
      frustumCulled={false}
    />
  );
};

export const MeasureLines: React.FC = () => {
  const showMeasureLines = useThemeStore((s) => s.showMeasureLines);
  const viewMode = useViewStore((s) => s.viewMode);
  if (!showMeasureLines || viewMode !== "song") return null;
  return <MeasureLinesInner />;
};
