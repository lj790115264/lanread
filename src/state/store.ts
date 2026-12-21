/**
 * Minimal pub/sub store for the whole app. Plain TS, no framework — keeps
 * re-render costs explicit and testable without a DOM.
 */

import type { DocumentPayload, Priority, ViewMode } from "../types";

export interface AppState {
  payload: DocumentPayload | null;
  viewMode: ViewMode;
  /** Currently active summary item id (drives the `active` highlight). */
  activeSummaryId: string | null;
  /** Manual re-selection mode for the given item id. */
  selectingFor: string | null;
  priorityFilter: Priority | "all";
  /** Editor has unsaved changes. */
  docDirty: boolean;
  /** Payload received while dirty, awaiting the user's conflict choice. */
  pendingPayload: DocumentPayload | null;
  /** Editor reports the on-disk hash it was loaded from. */
  editorBaseHash: string | null;
  narrow: boolean;
}

export type Listener = (state: AppState) => void;

export function initialState(): AppState {
  return {
    payload: null,
    viewMode: "reading",
    activeSummaryId: null,
    selectingFor: null,
    priorityFilter: "all",
    docDirty: false,
    pendingPayload: null,
    editorBaseHash: null,
    narrow: window.innerWidth < 900,
  };
}

export class Store {
  private state: AppState = initialState();
  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Shallow-merge a patch and notify. */
  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  /** Apply a fresh payload from open/reload/change, keeping selection state
   * coherent (active item may no longer exist). */
  applyPayload(payload: DocumentPayload, opts?: { force?: boolean }): void {
    const s = this.state;
    if (s.docDirty && !opts?.force) {
      this.set({ pendingPayload: payload });
      return;
    }
    const stillActive =
      payload.mapping.items.some((i) => i.id === s.activeSummaryId)
        ? s.activeSummaryId
        : null;
    this.set({
      payload,
      pendingPayload: null,
      activeSummaryId: stillActive,
      editorBaseHash: payload.doc_hash,
    });
  }
}
