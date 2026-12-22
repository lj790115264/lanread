/**
 * Minimal pub/sub store for the whole app. Plain TS, no framework — keeps
 * re-render costs explicit and testable without a DOM.
 */

import type { DocInfo, DocumentPayload, Priority, ViewMode } from "../types";

export interface AppState {
  payload: DocumentPayload | null;
  /** Key of the source document shown in the right pane. */
  activeDocKey: string | null;
  viewMode: ViewMode;
  /** Currently active summary item id (drives the `active` highlight). */
  activeSummaryId: string | null;
  priorityFilter: Priority | "all";
  /** Editor has unsaved changes. */
  docDirty: boolean;
  /** Payload received while dirty, awaiting the user's conflict choice. */
  pendingPayload: DocumentPayload | null;
  narrow: boolean;
  /** Notes column toggle (persisted preference). */
  notesVisible: boolean;
}

export type Listener = (state: AppState) => void;

export function initialState(): AppState {
  return {
    payload: null,
    activeDocKey: null,
    viewMode: "reading",
    activeSummaryId: null,
    priorityFilter: "all",
    docDirty: false,
    pendingPayload: null,
    narrow: window.innerWidth < 900,
    notesVisible: true,
  };
}

export class Store {
  private state: AppState = initialState();
  private listeners = new Set<Listener>();

  get(): AppState {
    return this.state;
  }

  /** The source document currently shown in the right pane. */
  activeDoc(): DocInfo | null {
    const s = this.state;
    if (!s.payload) return null;
    return (
      s.payload.docs.find((d) => d.key === s.activeDocKey) ??
      s.payload.docs[0] ??
      null
    );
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
    // Keep the user's focused doc when it still exists; otherwise fall back
    // to the payload's suggestion (primary).
    const keepDoc =
      s.activeDocKey && payload.docs.some((d) => d.key === s.activeDocKey)
        ? s.activeDocKey
        : payload.active_doc;
    this.set({
      payload,
      activeDocKey: keepDoc,
      pendingPayload: null,
      activeSummaryId: stillActive,
      notesVisible: payload.mapping.ui_state.notes_visible,
    });
  }
}
