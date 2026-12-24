export interface TextEditorHistory {
  draft: string;
  undoStack: string[];
  redoStack: string[];
}

export const MAX_EDITOR_HISTORY = 50;

export function createEditorHistory(initial = ''): TextEditorHistory {
  return { draft: initial, undoStack: [], redoStack: [] };
}

export function applyEditorChange(
  state: TextEditorHistory,
  nextText: string,
  recordHistory = true,
): TextEditorHistory {
  if (state.draft === nextText) return state;
  if (!recordHistory) {
    return { ...state, draft: nextText };
  }
  const undoStack =
    state.undoStack.length >= MAX_EDITOR_HISTORY
      ? [...state.undoStack.slice(1), state.draft]
      : [...state.undoStack, state.draft];
  return {
    draft: nextText,
    undoStack,
    redoStack: [],
  };
}

export function undoEditorChange(state: TextEditorHistory): TextEditorHistory {
  if (!state.undoStack.length) return state;
  const previous = state.undoStack[state.undoStack.length - 1];
  const redoStack =
    state.redoStack.length >= MAX_EDITOR_HISTORY
      ? [...state.redoStack.slice(1), state.draft]
      : [...state.redoStack, state.draft];
  return {
    draft: previous,
    undoStack: state.undoStack.slice(0, -1),
    redoStack,
  };
}

export function redoEditorChange(state: TextEditorHistory): TextEditorHistory {
  if (!state.redoStack.length) return state;
  const next = state.redoStack[state.redoStack.length - 1];
  const undoStack =
    state.undoStack.length >= MAX_EDITOR_HISTORY
      ? [...state.undoStack.slice(1), state.draft]
      : [...state.undoStack, state.draft];
  return {
    draft: next,
    undoStack,
    redoStack: state.redoStack.slice(0, -1),
  };
}

export function insertEditorToken(
  current: string,
  selection: { start: number; end: number },
  insert: string,
  offset?: number,
): { text: string; cursor: number } {
  const safeStart = Math.max(0, Math.min(selection.start, current.length));
  const safeEnd = Math.max(safeStart, Math.min(selection.end, current.length));
  const text = current.slice(0, safeStart) + insert + current.slice(safeEnd);
  const clampedOffset =
    offset === undefined ? insert.length : Math.max(0, Math.min(offset, insert.length));
  return { text, cursor: safeStart + clampedOffset };
}
