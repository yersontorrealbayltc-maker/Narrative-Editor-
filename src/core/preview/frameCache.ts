import type { PreviewMemoryCacheStats } from '../types';

export interface PreviewFrameCacheEntry<T> {
  key: string;
  signature: string;
  width: number;
  height: number;
  bytes: number;
  value: T;
  lastUsedTick: number;
}

export interface PreviewFrameMemoryCacheOptions<T> {
  maxEntries?: number;
  maxMemoryBytes?: number;
  disposeValue?: (value: T) => void;
}

/**
 * Bounded LRU frame cache with strict byte budget and content-signature validation.
 * Zero DOM/React dependencies: works identically for HTMLCanvasElement/ImageBitmap in browser
 * and Buffer/RasterFrame in Node tests.
 */
export class PreviewFrameMemoryCache<T> {
  private maxEntries: number;
  private maxMemoryBytes: number;
  private readonly disposeValue?: (value: T) => void;
  private readonly entries = new Map<string, PreviewFrameCacheEntry<T>>();
  private memoryBytesUsed = 0;
  private tick = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options?: PreviewFrameMemoryCacheOptions<T>) {
    this.maxEntries = Math.max(1, Math.round(options?.maxEntries ?? 64));
    this.maxMemoryBytes = Math.max(1024, Math.round(options?.maxMemoryBytes ?? 32 * 1024 * 1024));
    this.disposeValue = options?.disposeValue;
  }

  setLimits(limits: { maxEntries?: number; maxMemoryBytes?: number }): number {
    if (limits.maxEntries !== undefined && Number.isFinite(limits.maxEntries)) {
      this.maxEntries = Math.max(1, Math.round(limits.maxEntries));
    }
    if (limits.maxMemoryBytes !== undefined && Number.isFinite(limits.maxMemoryBytes)) {
      this.maxMemoryBytes = Math.max(1024, Math.round(limits.maxMemoryBytes));
    }
    let evicted = 0;
    while (
      this.entries.size > 0 &&
      (this.entries.size > this.maxEntries || this.memoryBytesUsed > this.maxMemoryBytes)
    ) {
      if (!this.evictOldest()) break;
      evicted++;
    }
    return evicted;
  }

  get(key: string, expectedSignature: string): T | null {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (entry.signature !== expectedSignature) {
      // Selective invalidation on content mismatch
      this.removeInternal(key);
      this.misses++;
      return null;
    }
    entry.lastUsedTick = ++this.tick;
    this.hits++;
    return entry.value;
  }

  hasMatching(key: string, expectedSignature: string): boolean {
    const entry = this.entries.get(key);
    return Boolean(entry && entry.signature === expectedSignature);
  }

  set(
    key: string,
    signature: string,
    value: T,
    width: number,
    height: number,
    bytes?: number
  ): boolean {
    const estimatedBytes = Math.max(
      1,
      Math.round(bytes ?? Math.max(1, width) * Math.max(1, height) * 4)
    );

    if (this.entries.has(key)) {
      this.removeInternal(key);
    }

    // Do not retain a single frame larger than the entire configured memory budget
    if (estimatedBytes > this.maxMemoryBytes) {
      this.disposeValue?.(value);
      return false;
    }

    while (
      this.entries.size > 0 &&
      (this.entries.size >= this.maxEntries ||
        this.memoryBytesUsed + estimatedBytes > this.maxMemoryBytes)
    ) {
      if (!this.evictOldest()) break;
    }

    this.entries.set(key, {
      key,
      signature,
      width,
      height,
      bytes: estimatedBytes,
      value,
      lastUsedTick: ++this.tick,
    });
    this.memoryBytesUsed += estimatedBytes;
    return true;
  }

  invalidate(key: string): boolean {
    return this.removeInternal(key);
  }

  invalidatePrefix(prefix: string): number {
    let count = 0;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        if (this.removeInternal(key)) count++;
      }
    }
    return count;
  }

  clear(): number {
    const count = this.entries.size;
    for (const entry of this.entries.values()) {
      this.disposeValue?.(entry.value);
    }
    this.entries.clear();
    this.memoryBytesUsed = 0;
    return count;
  }

  getStats(): PreviewMemoryCacheStats {
    return {
      entries: this.entries.size,
      maxEntries: this.maxEntries,
      memoryBytesUsed: this.memoryBytesUsed,
      maxMemoryBytes: this.maxMemoryBytes,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
    };
  }

  dispose(): void {
    this.clear();
  }

  private removeInternal(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.disposeValue?.(entry.value);
    this.memoryBytesUsed = Math.max(0, this.memoryBytesUsed - entry.bytes);
    this.entries.delete(key);
    return true;
  }

  private evictOldest(): boolean {
    let oldestKey: string | null = null;
    let oldestTick = Infinity;
    for (const [k, entry] of this.entries.entries()) {
      if (entry.lastUsedTick < oldestTick) {
        oldestTick = entry.lastUsedTick;
        oldestKey = k;
      }
    }
    if (oldestKey === null) return false;
    this.removeInternal(oldestKey);
    this.evictions++;
    return true;
  }
}
