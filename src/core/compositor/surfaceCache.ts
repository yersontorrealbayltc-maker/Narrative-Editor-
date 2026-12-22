export const DEFAULT_MAX_CACHED_SURFACES = 12;
export const DEFAULT_MAX_CACHE_MEMORY_MB = 64;
export const DEFAULT_MAX_CACHE_MEMORY_BYTES = DEFAULT_MAX_CACHE_MEMORY_MB * 1024 * 1024;

export interface SurfaceFactory<T> {
  create: (width: number, height: number) => T;
  dispose: (surface: T) => void;
  estimateBytes?: (width: number, height: number, surface?: T) => number;
}

export interface SurfaceCacheStats {
  size: number;
  maxEntries: number;
  memoryBytesUsed: number;
  maxMemoryBytes: number;
  hits: number;
  misses: number;
  evicted: number;
}

interface CacheEntry<T> {
  key: string;
  signature: string;
  width: number;
  height: number;
  bytes: number;
  surface: T;
  lastUsedTick: number;
}

/**
 * Bounded LRU surface cache with configurable entry count AND memory byte budget,
 * designed for 4 GB RAM hardware.
 * Zero DOM/React dependencies so both headless RasterCompositorEngine
 * and browser CanvasCompositor reuse identical eviction & selective invalidation rules.
 */
export class BoundedSurfaceCache<T> {
  private maxEntries: number;
  private maxMemoryBytes: number;
  private readonly factory: SurfaceFactory<T>;
  private readonly map = new Map<string, CacheEntry<T>>();
  private memoryBytesUsed = 0;
  private tick = 0;
  private hits = 0;
  private misses = 0;
  private evictedCount = 0;

  constructor(
    factory: SurfaceFactory<T>,
    maxEntries = DEFAULT_MAX_CACHED_SURFACES,
    maxMemoryBytes = DEFAULT_MAX_CACHE_MEMORY_BYTES
  ) {
    this.factory = factory;
    this.maxEntries = Math.max(1, Math.round(maxEntries));
    this.maxMemoryBytes = Math.max(1024, Math.round(maxMemoryBytes));
  }

  private estimateEntryBytes(width: number, height: number, surface?: T): number {
    if (this.factory.estimateBytes) {
      return Math.max(0, Math.round(this.factory.estimateBytes(width, height, surface)));
    }
    return Math.max(1, Math.round(width)) * Math.max(1, Math.round(height)) * 4;
  }

  setLimits(limits: { maxEntries?: number; maxMemoryBytes?: number }): number {
    if (limits.maxEntries !== undefined && Number.isFinite(limits.maxEntries)) {
      this.maxEntries = Math.max(1, Math.round(limits.maxEntries));
    }
    if (limits.maxMemoryBytes !== undefined && Number.isFinite(limits.maxMemoryBytes)) {
      this.maxMemoryBytes = Math.max(1024, Math.round(limits.maxMemoryBytes));
    }
    let evictedNow = 0;
    while (
      this.map.size > 0 &&
      (this.map.size > this.maxEntries || this.memoryBytesUsed > this.maxMemoryBytes)
    ) {
      if (!this.evictOldest()) break;
      evictedNow++;
    }
    return evictedNow;
  }

  getIfMatch(key: string, signature: string, width: number, height: number): T | null {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (entry.signature !== signature || entry.width !== width || entry.height !== height) {
      this.misses++;
      return null;
    }
    entry.lastUsedTick = ++this.tick;
    this.hits++;
    return entry.surface;
  }

  acquireWritable(key: string, signature: string, width: number, height: number): T {
    const existing = this.map.get(key);
    if (existing) {
      if (existing.width === width && existing.height === height) {
        existing.signature = signature;
        existing.lastUsedTick = ++this.tick;
        return existing.surface;
      }
      this.factory.dispose(existing.surface);
      this.memoryBytesUsed = Math.max(0, this.memoryBytesUsed - existing.bytes);
      this.map.delete(key);
    }

    const projectedBytes = this.estimateEntryBytes(width, height);
    while (
      this.map.size > 0 &&
      (this.map.size >= this.maxEntries ||
        this.memoryBytesUsed + projectedBytes > this.maxMemoryBytes)
    ) {
      if (!this.evictOldest()) break;
    }

    const surface = this.factory.create(width, height);
    const bytes = this.estimateEntryBytes(width, height, surface);
    this.map.set(key, {
      key,
      signature,
      width,
      height,
      bytes,
      surface,
      lastUsedTick: ++this.tick,
    });
    this.memoryBytesUsed += bytes;
    return surface;
  }

  invalidate(key: string): boolean {
    const entry = this.map.get(key);
    if (!entry) return false;
    this.factory.dispose(entry.surface);
    this.memoryBytesUsed = Math.max(0, this.memoryBytesUsed - entry.bytes);
    this.map.delete(key);
    return true;
  }

  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const [key, entry] of Array.from(this.map.entries())) {
      if (key.startsWith(prefix)) {
        this.factory.dispose(entry.surface);
        this.memoryBytesUsed = Math.max(0, this.memoryBytesUsed - entry.bytes);
        this.map.delete(key);
        removed++;
      }
    }
    return removed;
  }

  private evictOldest(): boolean {
    let oldestKey: string | null = null;
    let oldestTick = Infinity;
    for (const [k, entry] of this.map.entries()) {
      if (entry.lastUsedTick < oldestTick) {
        oldestTick = entry.lastUsedTick;
        oldestKey = k;
      }
    }
    if (oldestKey === null) return false;
    const target = this.map.get(oldestKey);
    if (target) {
      this.factory.dispose(target.surface);
      this.memoryBytesUsed = Math.max(0, this.memoryBytesUsed - target.bytes);
    }
    this.map.delete(oldestKey);
    this.evictedCount++;
    return true;
  }

  getStats(): SurfaceCacheStats {
    return {
      size: this.map.size,
      maxEntries: this.maxEntries,
      memoryBytesUsed: this.memoryBytesUsed,
      maxMemoryBytes: this.maxMemoryBytes,
      hits: this.hits,
      misses: this.misses,
      evicted: this.evictedCount,
    };
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
  }

  dispose(): void {
    for (const entry of this.map.values()) {
      this.factory.dispose(entry.surface);
    }
    this.map.clear();
    this.memoryBytesUsed = 0;
  }
}
