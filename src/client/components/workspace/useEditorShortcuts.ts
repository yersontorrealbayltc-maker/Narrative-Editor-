import { useEffect } from 'react';

interface UseEditorShortcutsOptions {
  onSave: () => Promise<void> | void;
  onUndo: () => void;
  onRedo: () => void;
  onDuplicateSelected: () => void;
  onTogglePlay: () => void;
  onSplitAtPlayhead: () => void;
  onDeleteSelected: () => void;
  onStepFrame: (dir: -1 | 1) => void;
  onAddMarkerAtPlayhead: () => void;
}

export function useEditorShortcuts({
  onSave,
  onUndo,
  onRedo,
  onDuplicateSelected,
  onTogglePlay,
  onSplitAtPlayhead,
  onDeleteSelected,
  onStepFrame,
  onAddMarkerAtPlayhead,
}: UseEditorShortcutsOptions): void {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (isInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void onSave();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        onUndo();
      } else if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        e.preventDefault();
        onRedo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        onDuplicateSelected();
      } else if (e.code === 'Space') {
        e.preventDefault();
        onTogglePlay();
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        onSplitAtPlayhead();
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onDeleteSelected();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onStepFrame(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onStepFrame(1);
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        onAddMarkerAtPlayhead();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    onSave,
    onUndo,
    onRedo,
    onDuplicateSelected,
    onTogglePlay,
    onSplitAtPlayhead,
    onDeleteSelected,
    onStepFrame,
    onAddMarkerAtPlayhead,
  ]);
}
