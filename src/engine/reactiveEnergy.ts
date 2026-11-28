import { activeNotes } from "@/engine/activeNotes";
import { PIANO_KEYS } from "@/engine/pianoLayout";

export interface ReactiveSignals {
  energy: number;      // 0..1 smoothed overall intensity
  bassEnergy: number;  // 0..1 smoothed bass intensity (MIDI 21..54, A0..F#3)
  centerX: number;     // 0..1 smoothed horizontal center of playing (default 0.5)
  flowPhase: number;   // monotonically increasing phase for smooth shader drift
}

export class ReactiveEnergyTracker {
  readonly state: ReactiveSignals = {
    energy: 0,
    bassEnergy: 0,
    centerX: 0.5,
    flowPhase: 0,
  };

  update(deltaSec: number, reactiveEnabled: boolean): ReactiveSignals {
    const dt = Math.min(0.05, Math.max(0, deltaSec));

    if (!reactiveEnabled) {
      // Smoothly relax toward calm idle drift when reactivity is turned off
      const relax = 1 - Math.exp(-dt * 4.0);
      this.state.energy += (0 - this.state.energy) * relax;
      this.state.bassEnergy += (0 - this.state.bassEnergy) * relax;
      this.state.centerX += (0.5 - this.state.centerX) * relax;
      this.state.flowPhase += dt * 0.45;
      return this.state;
    }

    let totalWeight = 0;
    let bassWeight = 0;
    let weightedX = 0;

    for (let k = 0; k < 88; k++) {
      const liveH = activeNotes.liveHand[k];
      const songH = activeNotes.songHand[k];
      let w = 0;
      if (liveH !== 0) {
        w = (0.45 + 0.55 * activeNotes.liveVelocity[k]) * 1.0;
      } else if (songH !== 0) {
        w = (0.45 + 0.55 * activeNotes.songVelocity[k]) * 0.6;
      }
      if (w <= 0) continue;

      totalWeight += w;
      if (k < 34) {
        // MIDI 21..54 (A0..F#3)
        bassWeight += w;
      }
      weightedX += (PIANO_KEYS[k].centerX / 52) * w;
    }

    // Soft-compress polyphony so 1 note is gentle and chords build smoothly
    const targetEnergy = 1 - Math.exp(-totalWeight * 0.28);
    const targetBass = 1 - Math.exp(-bassWeight * 0.34);

    // Smooth musical attack (~130ms) and sustain-like release (~520ms)
    const energyRate = targetEnergy > this.state.energy ? 7.5 : 1.9;
    const bassRate = targetBass > this.state.bassEnergy ? 8.0 : 2.1;
    this.state.energy += (targetEnergy - this.state.energy) * (1 - Math.exp(-dt * energyRate));
    this.state.bassEnergy += (targetBass - this.state.bassEnergy) * (1 - Math.exp(-dt * bassRate));

    if (totalWeight > 0.01) {
      const targetX = weightedX / totalWeight;
      this.state.centerX += (targetX - this.state.centerX) * (1 - Math.exp(-dt * 3.5));
    } else {
      this.state.centerX += (0.5 - this.state.centerX) * (1 - Math.exp(-dt * 0.7));
    }

    this.state.flowPhase += dt * (0.38 + this.state.energy * 0.70 + this.state.bassEnergy * 0.30);
    return this.state;
  }
}

export const reactiveEnergy = new ReactiveEnergyTracker();
