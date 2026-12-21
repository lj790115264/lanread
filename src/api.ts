/** Typed wrappers over Tauri invoke + events. */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type {
  ChangedEvent,
  DocumentPayload,
  ErrorEvent,
  SaveOutcome,
  UiState,
} from "./types";

export function openDocument(path: string): Promise<DocumentPayload> {
  return invoke("open_document", { path });
}

export function reloadDocument(): Promise<DocumentPayload | null> {
  return invoke("reload_document");
}

export function pairSummary(summary: string): Promise<DocumentPayload> {
  return invoke("pair_summary", { summary });
}

export function saveDocument(
  path: string,
  content: string,
  baseHash: string,
  force: boolean,
): Promise<SaveOutcome> {
  return invoke("save_document", { path, content, baseHash, force });
}

export function overrideSources(
  summaryId: string,
  doc: string,
  blockIds: string[],
): Promise<DocumentPayload> {
  return invoke("override_sources", { summaryId, doc, blockIds });
}

export function togglePin(summaryId: string, pinned: boolean): Promise<void> {
  return invoke("toggle_pin", { summaryId, pinned });
}

export function saveUiState(uiState: UiState): Promise<void> {
  return invoke("save_ui_state", { uiState });
}

export function revealInFolder(path: string): Promise<void> {
  return invoke("reveal_in_folder", { path });
}

export function onDocChanged(
  handler: (event: ChangedEvent) => void,
): Promise<UnlistenFn> {
  return listen<ChangedEvent>("doc://changed", (e) => handler(e.payload));
}

export function onDocError(
  handler: (event: ErrorEvent) => void,
): Promise<UnlistenFn> {
  return listen<ErrorEvent>("doc://error", (e) => handler(e.payload));
}

export function onDragDrop(
  handler: (paths: string[]) => void,
): Promise<UnlistenFn> {
  return listen<{ paths: string[] }>("tauri://drag-drop", (e) =>
    handler(e.payload.paths),
  );
}
