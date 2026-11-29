import React, { useRef, useEffect, useMemo } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { PIANO_KEYS } from "@/engine/pianoLayout";
import { activeNotes } from "@/engine/activeNotes";
import { useThemeStore } from "@/stores/useThemeStore";

const KEY_COUNT = 88;
const MAX_PARTICLES = 900;

// Particle kind constants:
// 0 = Spark (crisp streak), 1 = Star (4-point rotating glint)
const KIND_SPARK = 0;
const KIND_STAR = 1;

function createImpactFlareTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const cx = size * 0.5;
    const cy = size * 0.5;
    const radius = size * 0.5;
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    gradient.addColorStop(0.0, "rgba(255, 255, 255, 1.0)");
    gradient.addColorStop(0.18, "rgba(255, 255, 255, 0.9)");
    gradient.addColorStop(0.38, "rgba(255, 255, 255, 0.45)");
    gradient.addColorStop(0.62, "rgba(255, 255, 255, 0.14)");
    gradient.addColorStop(0.85, "rgba(255, 255, 255, 0.025)");
    gradient.addColorStop(1.0, "rgba(255, 255, 255, 0.0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

const PARTICLE_VERTEX_SHADER = /* glsl */ `
attribute vec3 aPartColor;
attribute float aPartAlpha;
attribute float aPartKind;
attribute float aPartAngle;

varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
varying float vAngle;

void main() {
  vUv = uv;
  vColor = aPartColor;
  vAlpha = aPartAlpha;
  vKind = aPartKind;
  vAngle = aPartAngle;

  vec4 mvPosition = vec4(position, 1.0);
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif
  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;
}
`;

const PARTICLE_FRAGMENT_SHADER = /* glsl */ `
varying vec2 vUv;
varying vec3 vColor;
varying float vAlpha;
varying float vKind;
varying float vAngle;

vec2 rotate2d(vec2 uv, float rotation, vec2 mid) {
  float c = cos(rotation);
  float s = sin(rotation);
  vec2 d = uv - mid;
  return vec2(c * d.x + s * d.y, c * d.y - s * d.x) + mid;
}

void main() {
  vec2 p = vUv - 0.5;
  float r = length(p);

  if (vKind < 0.5) {
    // Spark: crisp tapered diamond/streak with bright white-hot core
    float d = abs(p.x) * 1.85 + abs(p.y);
    float shape = smoothstep(0.5, 0.04, d);
    if (shape < 0.01) discard;
    vec3 col = mix(vColor, vec3(1.0), smoothstep(0.32, 0.0, r) * 0.85);
    float a = shape * vAlpha;
    gl_FragColor = vec4(col, a);
  } else {
    // Star: crisp 4-point twinkling starlight glint rotated in UV space (zero ortho distortion)
    float edgeFade = smoothstep(0.5, 0.34, r);
    if (edgeFade < 0.005) discard;
    vec2 rUv = rotate2d(vUv, vAngle, vec2(0.5));
    vec2 lightUvX = vec2(rUv.x * 0.1 + 0.45, rUv.y * 0.5 + 0.25);
    float lightX = 0.018 / max(distance(lightUvX, vec2(0.5)), 0.004);
    vec2 lightUvY = vec2(rUv.y * 0.1 + 0.45, rUv.x * 0.5 + 0.25);
    float lightY = 0.018 / max(distance(lightUvY, vec2(0.5)), 0.004);
    float strength = clamp(lightX * lightY * 0.9, 0.0, 2.4) * edgeFade;
    if (strength < 0.01) discard;
    vec3 col = mix(vColor, vec3(1.0), smoothstep(0.18, 0.0, r) * 0.82);
    float a = min(1.0, strength) * vAlpha;
    gl_FragColor = vec4(col, a);
  }
}
`;

const ImpactFlares: React.FC = () => {
  const flareMeshRef = useRef<THREE.InstancedMesh>(null);

  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const tempColor = useMemo(() => new THREE.Color(), []);
  const whiteColor = useMemo(() => new THREE.Color(1, 1, 1), []);
  const rightThreeColor = useMemo(() => new THREE.Color(), []);
  const leftThreeColor = useMemo(() => new THREE.Color(), []);

  const onsetFlash = useMemo(() => new Float32Array(KEY_COUNT), []);
  const holdGlow = useMemo(() => new Float32Array(KEY_COUNT), []);
  const lastActiveHand = useMemo(() => new Uint8Array(KEY_COUNT), []);
  const prevHandState = useMemo(() => new Uint8Array(KEY_COUNT), []);

  const quadGeometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const flareTexture = useMemo(() => createImpactFlareTexture(), []);
  const flareMaterial = useMemo(
    () =>
      new THREE.MeshBasicMaterial({
        map: flareTexture,
        toneMapped: false,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    [flareTexture]
  );

  useEffect(() => {
    if (flareMeshRef.current && !flareMeshRef.current.instanceColor) {
      flareMeshRef.current.instanceColor = new THREE.InstancedBufferAttribute(
        new Float32Array(KEY_COUNT * 3),
        3
      );
    }
    return () => {
      quadGeometry.dispose();
      flareTexture.dispose();
      flareMaterial.dispose();
    };
  }, [quadGeometry, flareTexture, flareMaterial]);

  useFrame((state, delta) => {
    const flareMesh = flareMeshRef.current;
    if (!flareMesh) return;

    const { rightHandColor, leftHandColor } = useThemeStore.getState();
    rightThreeColor.set(rightHandColor);
    leftThreeColor.set(leftHandColor);

    const clampedDelta = Math.min(0.1, delta);
    const pxPerWorldX = Math.max(1, state.size.width) / 52;
    const pxPerWorldY = Math.max(1, state.size.height) / 100;
    const worldAspect = pxPerWorldX / pxPerWorldY;

    tempObject.rotation.set(0, 0, 0);

    for (let k = 0; k < KEY_COUNT; k++) {
      const hand = activeNotes.getHand(k);
      const vel = activeNotes.getVelocity(k);
      const key = PIANO_KEYS[k];

      if (hand !== 0) {
        lastActiveHand[k] = hand;
        if (prevHandState[k] === 0) {
          onsetFlash[k] = Math.max(0.55, vel);
        }
        holdGlow[k] += (1.0 - holdGlow[k]) * Math.min(1.0, clampedDelta * 18.0);
      } else {
        holdGlow[k] *= Math.exp(-clampedDelta * 6.0);
      }

      onsetFlash[k] *= Math.exp(-clampedDelta * 11.0);
      prevHandState[k] = hand;

      const flash = onsetFlash[k];
      const hold = holdGlow[k];
      const baseColor =
        lastActiveHand[k] === 2 ? leftThreeColor : rightThreeColor;

      const flareActive = Math.max(flash, hold * 0.55);
      if (flareActive > 0.005) {
        const scaleX = key.width * (2.2 + flash * 1.4);
        const scaleY = scaleX * worldAspect * 0.55;
        tempObject.position.set(key.centerX, 18.0, 2.1);
        tempObject.scale.set(scaleX, scaleY, 1);
        tempObject.updateMatrix();
        flareMesh.setMatrixAt(k, tempObject.matrix);

        tempColor
          .copy(baseColor)
          .lerp(whiteColor, 0.35 * flash)
          .multiplyScalar(
            (1.35 + flash * 0.7) * Math.min(1.0, flareActive * 1.25)
          );
        flareMesh.setColorAt(k, tempColor);
      } else {
        tempObject.position.set(key.centerX, 18.0, -100);
        tempObject.scale.set(0, 0, 0);
        tempObject.updateMatrix();
        flareMesh.setMatrixAt(k, tempObject.matrix);
      }
    }

    flareMesh.instanceMatrix.needsUpdate = true;
    if (flareMesh.instanceColor) flareMesh.instanceColor.needsUpdate = true;
  });

  return (
    <instancedMesh
      ref={flareMeshRef}
      args={[quadGeometry, flareMaterial, KEY_COUNT]}
      frustumCulled={false}
    />
  );
};

const ParticleSystem: React.FC = () => {
  const particleMeshRef = useRef<THREE.InstancedMesh>(null);

  const tempObject = useMemo(() => new THREE.Object3D(), []);
  const tempColor = useMemo(() => new THREE.Color(), []);
  const whiteColor = useMemo(() => new THREE.Color(1, 1, 1), []);
  const rightThreeColor = useMemo(() => new THREE.Color(), []);
  const leftThreeColor = useMemo(() => new THREE.Color(), []);

  const prevHandState = useMemo(() => new Uint8Array(KEY_COUNT), []);
  const starHoldAcc = useMemo(() => new Float32Array(KEY_COUNT), []);

  // Particle Ring Buffer State (MAX_PARTICLES = 900)
  const pActive = useMemo(() => new Uint8Array(MAX_PARTICLES), []);
  const pKind = useMemo(() => new Uint8Array(MAX_PARTICLES), []);
  const pX = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pY = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pVx = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pVy = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pAge = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pLife = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pSize = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pPhase = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pFreq = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pSpin = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pR = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pG = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pB = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const pHeadRef = useRef<number>(0);

  // Particle instanced attribute buffers (zero GC in useFrame)
  const partColorArray = useMemo(() => new Float32Array(MAX_PARTICLES * 3), []);
  const partAlphaArray = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const partKindArray = useMemo(() => new Float32Array(MAX_PARTICLES), []);
  const partAngleArray = useMemo(() => new Float32Array(MAX_PARTICLES), []);

  const partColorAttr = useMemo(
    () => new THREE.InstancedBufferAttribute(partColorArray, 3),
    [partColorArray]
  );
  const partAlphaAttr = useMemo(
    () => new THREE.InstancedBufferAttribute(partAlphaArray, 1),
    [partAlphaArray]
  );
  const partKindAttr = useMemo(
    () => new THREE.InstancedBufferAttribute(partKindArray, 1),
    [partKindArray]
  );
  const partAngleAttr = useMemo(
    () => new THREE.InstancedBufferAttribute(partAngleArray, 1),
    [partAngleArray]
  );

  const particleGeometry = useMemo(() => {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.setAttribute("aPartColor", partColorAttr);
    geo.setAttribute("aPartAlpha", partAlphaAttr);
    geo.setAttribute("aPartKind", partKindAttr);
    geo.setAttribute("aPartAngle", partAngleAttr);
    return geo;
  }, [partColorAttr, partAlphaAttr, partKindAttr, partAngleAttr]);

  const particleMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: PARTICLE_VERTEX_SHADER,
        fragmentShader: PARTICLE_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        toneMapped: false,
        blending: THREE.AdditiveBlending,
      }),
    []
  );

  useEffect(() => {
    if (particleMeshRef.current) {
      particleMeshRef.current.count = 0;
    }
    return () => {
      particleGeometry.dispose();
      particleMaterial.dispose();
    };
  }, [particleGeometry, particleMaterial]);

  useFrame((state, delta) => {
    const particleMesh = particleMeshRef.current;
    if (!particleMesh) return;

    const { rightHandColor, leftHandColor, vfx } = useThemeStore.getState();
    rightThreeColor.set(rightHandColor);
    leftThreeColor.set(leftHandColor);

    const clampedDelta = Math.min(0.1, delta);
    const pxPerWorldX = Math.max(1, state.size.width) / 52;
    const pxPerWorldY = Math.max(1, state.size.height) / 100;
    const worldAspect = pxPerWorldX / pxPerWorldY;

    for (let k = 0; k < KEY_COUNT; k++) {
      const hand = activeNotes.getHand(k);
      const vel = activeNotes.getVelocity(k);
      const key = PIANO_KEYS[k];

      if (hand !== 0) {
        const spawnColor = hand === 2 ? leftThreeColor : rightThreeColor;

        if (prevHandState[k] === 0) {
          if (vfx.sparks) {
            const sparkCount = Math.round(2 + vel * 5);
            tempColor.copy(spawnColor).lerp(whiteColor, 0.5).multiplyScalar(2.2);

            for (let s = 0; s < sparkCount; s++) {
              const idx = pHeadRef.current;
              pHeadRef.current = (pHeadRef.current + 1) % MAX_PARTICLES;

              pActive[idx] = 1;
              pKind[idx] = KIND_SPARK;
              pX[idx] = key.centerX + (Math.random() - 0.5) * key.width * 0.95;
              pY[idx] = 18.0 + Math.random() * 0.5;
              pVx[idx] = ((Math.random() - 0.5) * 38.0) / worldAspect;
              pVy[idx] = (16.0 + Math.random() * 18.0) * Math.max(0.5, vel);
              pLife[idx] = 0.3 + Math.random() * 0.32;
              pAge[idx] = 0;
              pSize[idx] = 0.45 + Math.random() * 0.35;
              pR[idx] = tempColor.r;
              pG[idx] = tempColor.g;
              pB[idx] = tempColor.b;
            }
          }

          if (vfx.stars) {
            const starCount = vel > 0.6 ? 2 : 1;
            const starBright = 1.65 * (0.55 + 0.45 * vel);
            for (let st = 0; st < starCount; st++) {
              const idx = pHeadRef.current;
              pHeadRef.current = (pHeadRef.current + 1) % MAX_PARTICLES;

              pActive[idx] = 1;
              pKind[idx] = KIND_STAR;
              pX[idx] = key.centerX + (Math.random() - 0.5) * key.width * 1.15;
              pY[idx] = 18.3 + Math.random() * 0.9;
              pVx[idx] = ((Math.random() - 0.5) * 4.8) / worldAspect;
              pVy[idx] = (7.5 + Math.random() * 7.5) * Math.max(0.5, vel);
              pLife[idx] = 0.95 + Math.random() * 0.85;
              pAge[idx] = 0;
              pSize[idx] = 2.2 + Math.random() * 1.6;
              pPhase[idx] = Math.random() * Math.PI * 2;
              pFreq[idx] = 4.5 + Math.random() * 4.0;
              pSpin[idx] =
                (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.75);
              pR[idx] = spawnColor.r * starBright;
              pG[idx] = spawnColor.g * starBright;
              pB[idx] = spawnColor.b * starBright;
            }
          }
        } else if (vfx.stars) {
          starHoldAcc[k] += clampedDelta * (1.8 + vel * 2.0);
          if (starHoldAcc[k] >= 1.0) {
            starHoldAcc[k] %= 1.0;
            const idx = pHeadRef.current;
            pHeadRef.current = (pHeadRef.current + 1) % MAX_PARTICLES;
            const starBright = 1.55 * (0.55 + 0.45 * vel);

            pActive[idx] = 1;
            pKind[idx] = KIND_STAR;
            pX[idx] = key.centerX + (Math.random() - 0.5) * key.width * 0.95;
            pY[idx] = 18.3 + Math.random() * 0.7;
            pVx[idx] = ((Math.random() - 0.5) * 3.2) / worldAspect;
            pVy[idx] = 6.5 + Math.random() * 5.5;
            pLife[idx] = 1.0 + Math.random() * 0.8;
            pAge[idx] = 0;
            pSize[idx] = 2.0 + Math.random() * 1.5;
            pPhase[idx] = Math.random() * Math.PI * 2;
            pFreq[idx] = 4.5 + Math.random() * 3.5;
            pSpin[idx] =
              (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.7);
            pR[idx] = spawnColor.r * starBright;
            pG[idx] = spawnColor.g * starBright;
            pB[idx] = spawnColor.b * starBright;
          }
        }
      } else {
        starHoldAcc[k] = 0;
      }

      prevHandState[k] = hand;
    }

    let activeCount = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (pActive[i] === 0) continue;

      pAge[i] += clampedDelta;
      if (pAge[i] >= pLife[i]) {
        pActive[i] = 0;
        continue;
      }

      const progress = pAge[i] / pLife[i];
      let alpha = 0;
      let angle = 0;

      if (pKind[i] === KIND_SPARK) {
        pVx[i] *= Math.exp(-clampedDelta * 2.5);
        pVy[i] *= Math.exp(-clampedDelta * 3.8);
        pX[i] += pVx[i] * clampedDelta;
        pY[i] += pVy[i] * clampedDelta;

        alpha = Math.pow(1.0 - progress, 1.6);
        const speedRatio = Math.min(
          1.0,
          Math.hypot(pVx[i] * worldAspect, pVy[i]) / 32.0
        );

        tempObject.position.set(pX[i], pY[i], 1.25);
        tempObject.rotation.z =
          Math.atan2(-pVx[i], Math.max(0.1, pVy[i])) * 0.35;
        tempObject.scale.set(
          (pSize[i] * 1.15) / worldAspect,
          pSize[i] * (1.3 + speedRatio * 1.15),
          1
        );
      } else {
        pVx[i] *= Math.exp(-clampedDelta * 1.2);
        pVy[i] *= Math.exp(-clampedDelta * 1.1);
        pX[i] +=
          (pVx[i] +
            Math.sin(pAge[i] * 2.2 + pPhase[i]) * (1.1 / worldAspect)) *
          clampedDelta;
        pY[i] += (pVy[i] + 1.4) * clampedDelta;

        const twinkle =
          0.7 + 0.3 * Math.sin(pAge[i] * pFreq[i] + pPhase[i]);
        const popScale = Math.min(1.0, progress / 0.14) * (1.0 - progress * 0.35);
        alpha =
          Math.min(1.0, progress / 0.12) *
          Math.pow(1.0 - progress, 1.35) *
          twinkle;
        angle = Math.PI * 0.25 + pPhase[i] * 0.25 + pAge[i] * pSpin[i];

        const sz = pSize[i] * (0.55 + 0.45 * popScale);
        tempObject.position.set(pX[i], pY[i], 1.22);
        tempObject.rotation.z = 0;
        tempObject.scale.set(sz / worldAspect, sz, 1);
      }

      tempObject.updateMatrix();
      particleMesh.setMatrixAt(activeCount, tempObject.matrix);

      const cIdx = activeCount * 3;
      partColorArray[cIdx] = pR[i];
      partColorArray[cIdx + 1] = pG[i];
      partColorArray[cIdx + 2] = pB[i];
      partAlphaArray[activeCount] = alpha;
      partKindArray[activeCount] = pKind[i];
      partAngleArray[activeCount] = angle;

      activeCount++;
    }

    particleMesh.count = activeCount;
    particleMesh.instanceMatrix.needsUpdate = true;
    if (activeCount > 0) {
      partColorAttr.needsUpdate = true;
      partAlphaAttr.needsUpdate = true;
      partKindAttr.needsUpdate = true;
      partAngleAttr.needsUpdate = true;
    }
  });

  return (
    <instancedMesh
      ref={particleMeshRef}
      args={[particleGeometry, particleMaterial, MAX_PARTICLES]}
      frustumCulled={false}
    />
  );
};

export const HitEffects: React.FC = () => {
  const hasParticles = useThemeStore((s) => s.vfx.stars || s.vfx.sparks);

  return (
    <group>
      {/* 88 Key-Hit Impact Flares (centered at Y = 18.0) */}
      <ImpactFlares />

      {/* 900 Instanced Sparks & 4-Point Stars (lazy-mounted only when enabled) */}
      {hasParticles && <ParticleSystem />}
    </group>
  );
};
