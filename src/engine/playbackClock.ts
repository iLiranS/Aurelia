const HARD_SNAP_THRESHOLD_SEC = 0.12;
const DRIFT_DEADBAND_SEC = 0.008;
const DRIFT_CORRECTION_GAIN = 0.12;

class PlaybackClock {
  private anchorSongSec: number = 0;
  private anchorPerfMs: number = 0;
  private lastReturnedSec: number = 0;
  private isPlaying: boolean = false;
  private isWaiting: boolean = false;
  private isScrubbing: boolean = false;
  private tempoScale: number = 1.0;

  constructor() {
    this.anchorPerfMs = performance.now();
  }

  private rawTime(nowMs: number): number {
    if (!this.isPlaying || this.isWaiting || this.isScrubbing) {
      return this.anchorSongSec;
    }
    const elapsedSec = Math.max(0, (nowMs - this.anchorPerfMs) / 1000);
    return this.anchorSongSec + elapsedSec * this.tempoScale;
  }

  syncFromRust(songSec: number, isPlaying: boolean, tempoScale: number): void {
    if (this.isScrubbing) return;

    const nowMs = performance.now();
    const wasPlaying = this.isPlaying;
    const predicted = this.rawTime(nowMs);
    const drift = songSec - predicted;

    if (
      !wasPlaying ||
      !isPlaying ||
      this.isWaiting ||
      Math.abs(drift) > HARD_SNAP_THRESHOLD_SEC
    ) {
      this.anchorSongSec = songSec;
      this.anchorPerfMs = nowMs;
      this.lastReturnedSec = songSec;
    } else {
      // Smooth PLL-style drift correction: absorb IPC/audio-buffer jitter without stepping backward
      const correction =
        Math.abs(drift) > DRIFT_DEADBAND_SEC ? drift * DRIFT_CORRECTION_GAIN : 0;
      const nextAnchor = Math.max(this.lastReturnedSec, predicted + correction);
      this.anchorSongSec = nextAnchor;
      this.anchorPerfMs = nowMs;
    }

    this.isPlaying = isPlaying;
    this.tempoScale = tempoScale;
  }

  setScrubbing(scrubbing: boolean): void {
    const nowMs = performance.now();
    if (scrubbing && !this.isScrubbing) {
      const current = this.getTime();
      this.anchorSongSec = current;
      this.lastReturnedSec = current;
    }
    this.isScrubbing = scrubbing;
    this.anchorPerfMs = nowMs;
  }

  getIsScrubbing(): boolean {
    return this.isScrubbing;
  }

  setWaiting(waiting: boolean, songSec?: number): void {
    const nowMs = performance.now();
    if (typeof songSec === "number") {
      this.anchorSongSec = songSec;
      this.lastReturnedSec = songSec;
    } else if (waiting && !this.isWaiting) {
      const current = this.getTime();
      this.anchorSongSec = current;
      this.lastReturnedSec = current;
    }
    this.isWaiting = waiting;
    this.anchorPerfMs = nowMs;
  }

  seekLocal(songSec: number): void {
    this.anchorSongSec = songSec;
    this.lastReturnedSec = songSec;
    this.anchorPerfMs = performance.now();
  }

  getTime(): number {
    if (!this.isPlaying || this.isWaiting || this.isScrubbing) {
      return this.anchorSongSec;
    }
    const computed = this.rawTime(performance.now());
    const monotonic =
      computed < this.lastReturnedSec ? this.lastReturnedSec : computed;
    this.lastReturnedSec = monotonic;
    return monotonic;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  getTempoScale(): number {
    return this.tempoScale;
  }
}

export const playbackClock = new PlaybackClock();
