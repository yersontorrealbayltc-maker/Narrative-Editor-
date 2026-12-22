export type PlaybackHealthStatus = 'idle' | 'smooth' | 'degraded' | 'dropping';

export interface PlaybackTelemetrySnapshot {
  targetFps: number;
  actualFps: number;
  droppedFrames: number;
  renderedFrames: number;
  lastRenderMs: number;
  avgRenderMs: number;
  health: PlaybackHealthStatus;
}

/**
 * Tracks real playback frame delivery and render cost against the project target FPS.
 * Counts dropped frames strictly when real wall-clock intervals exceed the frame budget
 * (never simulated or fabricated).
 */
export class PlaybackPerformanceTracker {
  private targetFps: number;
  private isPlaying = false;
  private lastTickMs: number | null = null;
  private droppedFrames = 0;
  private renderedFrames = 0;
  private recentFrameIntervalsMs: number[] = [];
  private recentRenderDurationsMs: number[] = [];
  private lastRenderMs = 0;
  private readonly maxWindow = 30;

  constructor(targetFps = 30) {
    this.targetFps = Number.isFinite(targetFps) && targetFps > 0 ? targetFps : 30;
  }

  setTargetFps(fps: number): void {
    if (Number.isFinite(fps) && fps > 0) {
      this.targetFps = fps;
    }
  }

  startPlayback(nowMs: number): void {
    this.isPlaying = true;
    this.lastTickMs = nowMs;
    this.droppedFrames = 0;
    this.renderedFrames = 0;
    this.recentFrameIntervalsMs = [];
  }

  stopPlayback(): void {
    this.isPlaying = false;
    this.lastTickMs = null;
  }

  resetDroppedFrames(): void {
    this.droppedFrames = 0;
  }

  /**
   * Records a real rendered frame during playback or scrubbing.
   * During active playback, if elapsed wall-clock time since the previous frame
   * exceeds 1.5x the target frame interval, the skipped frames are counted accurately.
   */
  recordFrame(nowMs: number, renderDurationMs: number): PlaybackTelemetrySnapshot {
    const safeRenderMs = Math.max(0, Number.isFinite(renderDurationMs) ? renderDurationMs : 0);
    this.lastRenderMs = safeRenderMs;
    this.recentRenderDurationsMs.push(safeRenderMs);
    if (this.recentRenderDurationsMs.length > this.maxWindow) {
      this.recentRenderDurationsMs.shift();
    }

    if (this.isPlaying) {
      const budgetMs = 1000 / this.targetFps;
      if (this.lastTickMs !== null) {
        const elapsedMs = Math.max(0, nowMs - this.lastTickMs);
        // Ignore pauses/background tab suspensions (> 2s) so switching browser tabs isn't miscounted
        if (elapsedMs > 0 && elapsedMs < 2000) {
          this.recentFrameIntervalsMs.push(elapsedMs);
          if (this.recentFrameIntervalsMs.length > this.maxWindow) {
            this.recentFrameIntervalsMs.shift();
          }
          if (elapsedMs > budgetMs * 1.5) {
            const missed = Math.max(1, Math.floor(elapsedMs / budgetMs) - 1);
            this.droppedFrames += missed;
          }
        }
      }
      this.lastTickMs = nowMs;
      this.renderedFrames++;
    }

    return this.getSnapshot();
  }

  getSnapshot(): PlaybackTelemetrySnapshot {
    const avgRenderMs =
      this.recentRenderDurationsMs.length > 0
        ? this.recentRenderDurationsMs.reduce((a, b) => a + b, 0) /
          this.recentRenderDurationsMs.length
        : 0;

    let actualFps = 0;
    if (this.isPlaying && this.recentFrameIntervalsMs.length > 0) {
      const avgInterval =
        this.recentFrameIntervalsMs.reduce((a, b) => a + b, 0) /
        this.recentFrameIntervalsMs.length;
      actualFps = avgInterval > 0 ? Math.min(this.targetFps, 1000 / avgInterval) : this.targetFps;
    } else if (this.isPlaying) {
      actualFps = this.targetFps;
    }

    let health: PlaybackHealthStatus = 'idle';
    if (this.isPlaying) {
      const budgetMs = 1000 / this.targetFps;
      if (this.droppedFrames >= 3 || (actualFps > 0 && actualFps < this.targetFps * 0.75)) {
        health = 'dropping';
      } else if (this.droppedFrames > 0 || avgRenderMs > budgetMs * 0.85) {
        health = 'degraded';
      } else {
        health = 'smooth';
      }
    }

    return {
      targetFps: this.targetFps,
      actualFps: Number(actualFps.toFixed(1)),
      droppedFrames: this.droppedFrames,
      renderedFrames: this.renderedFrames,
      lastRenderMs: Number(this.lastRenderMs.toFixed(1)),
      avgRenderMs: Number(avgRenderMs.toFixed(1)),
      health,
    };
  }
}
