export interface BackgroundRenderTask<T = void> {
  id: string;
  frameIndex: number;
  timeSec: number;
  signature: string;
  run: (signal: AbortSignal) => Promise<T> | T;
}

export interface BackgroundRenderProgress {
  running: boolean;
  cancelled: boolean;
  total: number;
  completed: number;
  skipped: number;
  failed: number;
  currentFrameIndex: number | null;
}

/**
 * Cooperative background preview render scheduler with deterministic cancellation.
 * - `scheduleImmediate` preempts any active immediate render via AbortController.
 * - `startBackgroundBatch` executes queued frame pre-renders cooperatively across micro/macro ticks
 *   without starving UI input, and halts cleanly on `cancelBackground()` or `cancelAll()`.
 */
export class PreviewRenderScheduler {
  private immediateController: AbortController | null = null;
  private backgroundController: AbortController | null = null;
  private backgroundRunId = 0;
  private progress: BackgroundRenderProgress = {
    running: false,
    cancelled: false,
    total: 0,
    completed: 0,
    skipped: 0,
    failed: 0,
    currentFrameIndex: null,
  };

  getProgress(): BackgroundRenderProgress {
    return { ...this.progress };
  }

  /**
   * Cancels any previous in-flight immediate render and runs the latest playhead frame request.
   */
  async scheduleImmediate<T>(
    executor: (signal: AbortSignal) => Promise<T> | T
  ): Promise<{ cancelled: true } | { cancelled: false; value: T }> {
    if (this.immediateController) {
      this.immediateController.abort();
    }
    const controller = new AbortController();
    this.immediateController = controller;

    try {
      if (controller.signal.aborted) {
        return { cancelled: true };
      }
      const value = await executor(controller.signal);
      if (controller.signal.aborted) {
        return { cancelled: true };
      }
      return { cancelled: false, value };
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return { cancelled: true };
      }
      throw err;
    } finally {
      if (this.immediateController === controller) {
        this.immediateController = null;
      }
    }
  }

  /**
   * Starts a cancellable background pre-render batch.
   * Any previously running background batch is immediately aborted before starting the new one.
   */
  async startBackgroundBatch(
    tasks: BackgroundRenderTask[],
    options?: {
      yieldDelayMs?: number;
      shouldSkip?: (task: BackgroundRenderTask) => boolean;
      onProgress?: (progress: BackgroundRenderProgress) => void;
    }
  ): Promise<BackgroundRenderProgress> {
    this.cancelBackground();

    const runId = ++this.backgroundRunId;
    const controller = new AbortController();
    this.backgroundController = controller;
    const yieldDelayMs = Math.max(0, options?.yieldDelayMs ?? 4);

    this.progress = {
      running: tasks.length > 0,
      cancelled: false,
      total: tasks.length,
      completed: 0,
      skipped: 0,
      failed: 0,
      currentFrameIndex: null,
    };
    options?.onProgress?.(this.getProgress());

    if (tasks.length === 0) {
      this.backgroundController = null;
      return this.getProgress();
    }

    for (const task of tasks) {
      if (controller.signal.aborted || runId !== this.backgroundRunId) {
        this.progress.cancelled = true;
        this.progress.running = false;
        this.progress.currentFrameIndex = null;
        options?.onProgress?.(this.getProgress());
        return this.getProgress();
      }

      if (options?.shouldSkip?.(task)) {
        this.progress.skipped++;
        options?.onProgress?.(this.getProgress());
        continue;
      }

      this.progress.currentFrameIndex = task.frameIndex;
      options?.onProgress?.(this.getProgress());

      try {
        await task.run(controller.signal);
        if (controller.signal.aborted || runId !== this.backgroundRunId) {
          this.progress.cancelled = true;
          this.progress.running = false;
          this.progress.currentFrameIndex = null;
          options?.onProgress?.(this.getProgress());
          return this.getProgress();
        }
        this.progress.completed++;
      } catch (err) {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          this.progress.cancelled = true;
          this.progress.running = false;
          this.progress.currentFrameIndex = null;
          options?.onProgress?.(this.getProgress());
          return this.getProgress();
        }
        this.progress.failed++;
      }

      options?.onProgress?.(this.getProgress());

      // Yield to browser event loop / Node timer so UI & cancellation signals remain responsive
      await yieldToEventLoop(yieldDelayMs, controller.signal);
    }

    if (runId === this.backgroundRunId) {
      this.progress.running = false;
      this.progress.currentFrameIndex = null;
      this.backgroundController = null;
      options?.onProgress?.(this.getProgress());
    }
    return this.getProgress();
  }

  cancelImmediate(): void {
    if (this.immediateController) {
      this.immediateController.abort();
      this.immediateController = null;
    }
  }

  cancelBackground(): void {
    if (this.backgroundController) {
      this.backgroundController.abort();
      this.backgroundController = null;
    }
    if (this.progress.running) {
      this.progress.running = false;
      this.progress.cancelled = true;
      this.progress.currentFrameIndex = null;
    }
  }

  cancelAll(): void {
    this.cancelImmediate();
    this.cancelBackground();
  }

  isBackgroundRunning(): boolean {
    return this.progress.running;
  }
}

function yieldToEventLoop(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
