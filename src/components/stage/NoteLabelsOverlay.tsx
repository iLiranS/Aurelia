import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useThemeStore } from "@/stores/useThemeStore";
import { useViewStore } from "@/stores/useViewStore";
import { useLibraryStore } from "@/stores/useLibraryStore";
import { usePlaybackStore } from "@/stores/usePlaybackStore";
import { playbackClock } from "@/engine/playbackClock";
import { freeplayNotes } from "@/engine/freeplayNotes";
import {
  getKeyByMidi,
  getNoteBaseName,
  resolveNoteHand,
  type NoteNamingSystem,
} from "@/engine/pianoLayout";
import { QWERTY_KEY_SPECS, QWERTY_SPAN_SEMITONES } from "@/engine/qwertyLayout";
import { getCachedMelodyMask } from "@/engine/melodyFilter";
import type { MidiNote } from "@/types/midi";

const MAX_LABEL_INSTANCES = 2048;
const ATLAS_COLS = 8;
const ATLAS_ROWS = 6;
const CELL_W = 128;
const CELL_H = 64;

const IS_SHARP_PC = [
  false,
  true,
  false,
  true,
  false,
  false,
  true,
  false,
  true,
  false,
  true,
  false,
];

const QWERTY_OFFSET_TO_CELL = new Int16Array(QWERTY_SPAN_SEMITONES + 1).fill(-1);
for (let i = 0; i < QWERTY_KEY_SPECS.length; i++) {
  QWERTY_OFFSET_TO_CELL[QWERTY_KEY_SPECS[i].semitoneOffset] = 12 + i;
}

function findStartIndex(notes: MidiNote[], targetSec: number): number {
  let low = 0;
  let high = notes.length - 1;
  let result = notes.length;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (notes[mid].startSec >= targetSec) {
      result = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }

  return result;
}

/**
 * Pre-renders all 12 pitch-class note labels + 32 QWERTY keycap pills into a single
 * compact 768x288 (~0.86 MB) CanvasTexture atlas instead of a ~40 MB full-screen 2D canvas.
 */
function createLabelAtlas(noteNaming: NoteNamingSystem): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_COLS * CELL_W;
  canvas.height = ATLAS_ROWS * CELL_H;
  const ctx = canvas.getContext("2d");

  if (ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;

    // Cells 0..11: 12 pitch-class labels (C .. B or Do .. Si) drawn large to fill cell cleanly
    for (let pc = 0; pc < 12; pc++) {
      const col = pc % ATLAS_COLS;
      const row = Math.floor(pc / ATLAS_COLS);
      const cx = col * CELL_W + CELL_W * 0.5;
      const cy = row * CELL_H + CELL_H * 0.52;

      const label = getNoteBaseName(60 + pc, noteNaming);
      const isSharp = IS_SHARP_PC[pc];

      ctx.fillStyle = "rgba(255, 255, 255, 1.0)";
      ctx.strokeStyle = "rgba(9, 9, 11, 0.72)";

      if (!isSharp) {
        const fontSize =
          noteNaming === "solfege" ? (label.length >= 3 ? 38 : 44) : 48;
        ctx.lineWidth = 7.5;
        ctx.font = `800 ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
        ctx.strokeText(label, cx, cy);
        ctx.fillText(label, cx, cy);
      } else {
        const letterSize =
          noteNaming === "solfege" ? (label.length >= 3 ? 32 : 38) : 44;
        const sharpSize = Math.round(letterSize * 0.72);
        const sharpOffsetY = -letterSize * 0.15;
        ctx.lineWidth = 6.8;

        ctx.font = `800 ${letterSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
        if (noteNaming === "solfege") {
          const labelW = ctx.measureText(label).width;
          const labelX = cx - sharpSize * 0.26;
          const sharpX = cx + labelW * 0.5 + sharpSize * 0.06;
          ctx.strokeText(label, labelX, cy);
          ctx.fillText(label, labelX, cy);

          ctx.font = `800 ${sharpSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
          ctx.strokeText("#", sharpX, cy + sharpOffsetY);
          ctx.fillText("#", sharpX, cy + sharpOffsetY);
        } else {
          const letterOffsetX = -sharpSize * 0.30;
          const sharpOffsetX = letterSize * 0.40;
          ctx.strokeText(label, cx + letterOffsetX, cy);
          ctx.fillText(label, cx + letterOffsetX, cy);

          ctx.font = `800 ${sharpSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
          ctx.strokeText("#", cx + sharpOffsetX, cy + sharpOffsetY);
          ctx.fillText("#", cx + sharpOffsetX, cy + sharpOffsetY);
        }
      }
    }

    // Cells 12..43: 32 QWERTY keycap pill badges
    for (let i = 0; i < QWERTY_KEY_SPECS.length; i++) {
      const cellIdx = 12 + i;
      const col = cellIdx % ATLAS_COLS;
      const row = Math.floor(cellIdx / ATLAS_COLS);
      const cx = col * CELL_W + CELL_W * 0.5;
      const cy = row * CELL_H + CELL_H * 0.5;

      const pillW = 54;
      const pillH = 48;
      ctx.fillStyle = "rgba(9, 9, 11, 0.65)";
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(cx - pillW * 0.5, cy - pillH * 0.5, pillW, pillH, 11);
      } else {
        ctx.rect(cx - pillW * 0.5, cy - pillH * 0.5, pillW, pillH);
      }
      ctx.fill();

      ctx.font = "800 34px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "rgba(255, 255, 255, 1.0)";
      ctx.fillText(QWERTY_KEY_SPECS[i].label, cx, cy + 1.2);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapNearestFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

const LABEL_VERTEX_SHADER = /* glsl */ `
attribute float aCellIndex;
attribute float aLabelAlpha;

varying vec2 vUv;
varying float vCellIndex;
varying float vAlpha;

void main() {
  vUv = uv;
  vCellIndex = aCellIndex;
  vAlpha = aLabelAlpha;

  vec4 mvPosition = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const LABEL_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uAtlas;

varying vec2 vUv;
varying float vCellIndex;
varying float vAlpha;

void main() {
  if (vAlpha <= 0.005) discard;

  float idx = floor(vCellIndex + 0.5);
  float col = mod(idx, 8.0);
  float row = floor(idx / 8.0);

  vec2 cellUv = vec2(
    mix(0.015, 0.985, vUv.x),
    mix(0.03, 0.97, vUv.y)
  );
  vec2 atlasUv = vec2(
    (col + cellUv.x) / 8.0,
    1.0 - (row + 1.0 - cellUv.y) / 6.0
  );

  // Slight negative LOD bias keeps crisp strokes instead of over-blurred mip levels
  vec4 texel = texture2D(uAtlas, atlasUv, -0.75);
  float alpha = texel.a * vAlpha;
  if (alpha < 0.01) discard;

  gl_FragColor = vec4(texel.rgb, alpha);
  #include <colorspace_fragment>
}
`;

const NoteLabelsInstanced: React.FC = () => {
  const noteNaming = useThemeStore((s) => s.noteNaming);
  const meshRef = useRef<THREE.InstancedMesh>(null);

  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const cellArray = useMemo(() => new Float32Array(MAX_LABEL_INSTANCES), []);
  const alphaArray = useMemo(() => new Float32Array(MAX_LABEL_INSTANCES), []);

  const cellAttr = useMemo(() => {
    const attr = new THREE.InstancedBufferAttribute(cellArray, 1);
    attr.setUsage(THREE.DynamicDrawUsage);
    return attr;
  }, [cellArray]);

  const alphaAttr = useMemo(() => {
    const attr = new THREE.InstancedBufferAttribute(alphaArray, 1);
    attr.setUsage(THREE.DynamicDrawUsage);
    return attr;
  }, [alphaArray]);

  const geometry = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.setAttribute("aCellIndex", cellAttr);
    geo.setAttribute("aLabelAlpha", alphaAttr);
    return geo;
  }, [cellAttr, alphaAttr]);

  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uAtlas: { value: null as THREE.Texture | null },
        },
        vertexShader: LABEL_VERTEX_SHADER,
        fragmentShader: LABEL_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
      }),
    []
  );

  useEffect(() => {
    if (meshRef.current) {
      meshRef.current.count = 0;
    }
  }, []);

  useEffect(() => {
    const tex = createLabelAtlas(noteNaming);
    material.uniforms.uAtlas.value = tex;
    return () => {
      if (material.uniforms.uAtlas.value === tex) {
        material.uniforms.uAtlas.value = null;
      }
      tex.dispose();
      const img = tex.image as HTMLCanvasElement | undefined;
      if (img) {
        img.width = 0;
        img.height = 0;
      }
    };
  }, [noteNaming, material]);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame(({ size }) => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const cssW = Math.max(1, size.width);
    const cssH = Math.max(1, size.height);
    const pxPerWorldX = cssW / 52;
    const pxPerWorldY = cssH / 100;

    const { lookaheadSec, noteNaming: naming, qwertyPlayEnabled, qwertyBaseMidi } =
      useThemeStore.getState();
    const pixelsPerSec = 82 / Math.max(0.5, lookaheadSec);
    const viewMode = useViewStore.getState().viewMode;

    let count = 0;

    const pushLabel = (
      midi: number,
      visibleBottom: number,
      visibleTop: number,
      isHandActive: boolean
    ) => {
      if (count >= MAX_LABEL_INSTANCES) return;
      const key = getKeyByMidi(midi);
      if (!key) return;

      const barW = (key.width * 0.88) * pxPerWorldX;
      const barH = (visibleTop - visibleBottom) * pxPerWorldY;
      if (barH < 15 || barW < 11) return;

      const textWorldY =
        barH > 28
          ? visibleBottom + 12 / pxPerWorldY
          : (visibleBottom + visibleTop) * 0.5;

      // Soft fade-in at the very top edge of the waterfall (within top 28px)
      const distFromTopPx = (100 - textWorldY) * pxPerWorldY;
      const topFade = Math.min(1, Math.max(0, distFromTopPx / 28));
      if (topFade <= 0.02) return;

      const pc = ((midi % 12) + 12) % 12;
      const isSharp = IS_SHARP_PC[pc];
      const baseAlpha = (isHandActive ? 0.98 : 0.44) * topFade;

      // Match the 2:1 cell aspect ratio (128x64) with generous sizing for narrow # bars
      const labelPxW =
        naming === "solfege"
          ? Math.min(40, Math.max(24, barW * (isSharp ? 1.9 : 1.55)))
          : Math.min(38, Math.max(24, barW * (isSharp ? 1.85 : 1.45)));
      const labelPxH = labelPxW * (CELL_H / CELL_W);

      tempObject.position.set(key.centerX, textWorldY, 0.42);
      tempObject.scale.set(labelPxW / pxPerWorldX, labelPxH / pxPerWorldY, 1);
      tempObject.updateMatrix();
      mesh.setMatrixAt(count, tempObject.matrix);
      cellArray[count] = pc;
      alphaArray[count] = baseAlpha;
      count++;

      if (qwertyPlayEnabled && count < MAX_LABEL_INSTANCES) {
        const offset = midi - qwertyBaseMidi;
        if (offset >= 0 && offset <= QWERTY_SPAN_SEMITONES && barH >= 34 && barW >= 12) {
          const cellIdx = QWERTY_OFFSET_TO_CELL[offset];
          if (cellIdx >= 0) {
            const keyWorldY = textWorldY + 14.5 / pxPerWorldY;
            const keyDistFromTopPx = (100 - keyWorldY) * pxPerWorldY;
            if (keyWorldY <= visibleTop - 7 / pxPerWorldY && keyDistFromTopPx >= 10) {
              const badgePxW = Math.min(36, Math.max(24, barW * 1.55));
              const badgePxH = badgePxW * (CELL_H / CELL_W);
              tempObject.position.set(key.centerX, keyWorldY, 0.42);
              tempObject.scale.set(
                badgePxW / pxPerWorldX,
                badgePxH / pxPerWorldY,
                1
              );
              tempObject.updateMatrix();
              mesh.setMatrixAt(count, tempObject.matrix);
              cellArray[count] = cellIdx;
              alphaArray[count] = baseAlpha;
              count++;
            }
          }
        }
      }
    };

    if (viewMode === "freeplay") {
      const now = performance.now() / 1000;
      const liveNotes = freeplayNotes.getNotes();
      for (let i = 0; i < liveNotes.length; i++) {
        const note = liveNotes[i];
        const bottomY =
          note.endSec === null ? 18 : 18 + (now - note.endSec) * pixelsPerSec;
        const topY = 18 + (now - note.startSec) * pixelsPerSec;
        const visibleBottom = Math.max(18, bottomY);
        const visibleTop = Math.min(100, topY);
        if (visibleTop <= visibleBottom) continue;
        pushLabel(note.midi, visibleBottom, visibleTop, true);
        if (count >= MAX_LABEL_INSTANCES) break;
      }
    } else if (viewMode === "song") {
      const activeSong = useLibraryStore.getState().activeSong;
      if (activeSong && activeSong.notes.length > 0) {
        const now = playbackClock.getTime();
        const {
          rightHandActive,
          leftHandActive,
          melodyOnly,
          trackHands,
          splitPointMidi,
          useSplitPoint,
          transposeSemitones,
        } = usePlaybackStore.getState();

        const notes = activeSong.notes;
        const effectiveMelodyOnly =
          melodyOnly && rightHandActive && !leftHandActive;
        const melodyMask = effectiveMelodyOnly
          ? getCachedMelodyMask(
              notes,
              rightHandActive,
              leftHandActive,
              trackHands,
              splitPointMidi,
              useSplitPoint,
              transposeSemitones
            )
          : null;
        const startIndex = findStartIndex(notes, Math.max(0, now - 20));

        for (let i = startIndex; i < notes.length; i++) {
          const note = notes[i];
          if (note.startSec > now + lookaheadSec) break;

          const noteEndSec = note.startSec + note.durationSec;
          if (noteEndSec < now) continue;

          const shiftedMidi = note.midi + transposeSemitones;
          if (shiftedMidi < 21 || shiftedMidi > 108) continue;

          const hand = resolveNoteHand(
            note,
            trackHands,
            splitPointMidi,
            useSplitPoint,
            shiftedMidi
          );
          if (hand === "none") continue;

          const bottomY = 18 + (note.startSec - now) * pixelsPerSec;
          const topY = 18 + (noteEndSec - now) * pixelsPerSec;
          const visibleBottom = Math.max(18, bottomY);
          const visibleTop = Math.min(100, topY);
          if (visibleTop <= visibleBottom) continue;

          const isHandActive =
            (hand === "right" && rightHandActive) ||
            (hand === "left" && leftHandActive);
          const isNoteFocused =
            isHandActive && (!melodyMask || melodyMask[i] === 1);

          pushLabel(shiftedMidi, visibleBottom, visibleTop, isNoteFocused);
          if (count >= MAX_LABEL_INSTANCES) break;
        }
      }
    }

    if (count > 0 || mesh.count > 0) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (count > 0) {
        cellAttr.needsUpdate = true;
        alphaAttr.needsUpdate = true;
      }
    }
  });

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, MAX_LABEL_INSTANCES]}
      frustumCulled={false}
    />
  );
};

export const NoteLabelsOverlay: React.FC = () => {
  const showNoteLabels = useThemeStore((s) => s.showNoteLabels);
  const viewMode = useViewStore((s) => s.viewMode);

  if (!showNoteLabels || (viewMode !== "song" && viewMode !== "freeplay")) {
    return null;
  }

  return <NoteLabelsInstanced />;
};
