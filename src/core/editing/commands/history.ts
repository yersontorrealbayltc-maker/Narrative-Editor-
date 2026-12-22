import type { NarrativeProject } from '../../types';

export interface HistoryEntry {
  label: string;
  snapshot: NarrativeProject;
}

export class HistoryManager {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries = 80) {
    this.maxEntries = maxEntries;
  }

  record(previousState: NarrativeProject, label: string): void {
    this.undoStack.push({ label, snapshot: structuredClone(previousState) });
    if (this.undoStack.length > this.maxEntries) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  getUndoLabel(): string | null {
    return this.undoStack[this.undoStack.length - 1]?.label ?? null;
  }

  getRedoLabel(): string | null {
    return this.redoStack[this.redoStack.length - 1]?.label ?? null;
  }

  undo(currentState: NarrativeProject): NarrativeProject | null {
    const entry = this.undoStack.pop();
    if (!entry) return null;
    this.redoStack.push({ label: entry.label, snapshot: structuredClone(currentState) });
    return entry.snapshot;
  }

  redo(currentState: NarrativeProject): NarrativeProject | null {
    const entry = this.redoStack.pop();
    if (!entry) return null;
    this.undoStack.push({ label: entry.label, snapshot: structuredClone(currentState) });
    return entry.snapshot;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
