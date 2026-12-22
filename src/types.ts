/** Mirrors of the Rust serialization shapes (snake_case, per design §3.2). */

export type Priority = "must_read" | "suggested" | "optional";
export type SourceStatus = "matched" | "shifted" | "drifted" | "stale";
export type ViewMode = "reading" | "editing";

export interface BlockInfo {
  id: string;
  kind: string;
  start_line: number;
  end_line: number;
  start_byte: number;
  end_byte: number;
  excerpt: string;
}

export interface Source {
  /** Source document key ("" = the primary/only doc, legacy summaries). */
  doc: string;
  block_id: string;
  norm_hash: string;
  excerpt: string;
  anchor_lines: string;
  status: SourceStatus;
}

export interface Item {
  id: string;
  item_key: string;
  topic_id: string;
  priority: Priority;
  summary: string;
  sources: Source[];
}

export interface Topic {
  id: string;
  title: string;
  priority: Priority;
}

export interface UiState {
  split_ratio: number;
  last_active_summary_id: string | null;
  summary_scroll_ratio: number;
  doc_scroll_ratio: number;
  view_mode: ViewMode;
  notes_visible: boolean;
  notes_ratio: number;
}

export interface MappingDoc {
  schema_version: number;
  doc_path: string;
  /** All source doc paths, primary first (multi-source summaries). */
  doc_paths: string[];
  summary_path: string;
  doc_hash: string;
  generated_at: string;
  topics: Topic[];
  items: Item[];
  ui_state: UiState;
}

export interface DocInfo {
  /** Front matter `sources:` key, or the file stem for auto-paired docs. */
  key: string;
  path: string;
  doc_hash: string;
  content: string;
  html: string;
  blocks: BlockInfo[];
}

/** Personal notes sidecar (`<stem>.notes.md`); content is raw file text. */
export interface NotesInfo {
  path: string;
  content: string;
}

export interface DocumentPayload {
  /** All source documents (one element for legacy single-doc summaries). */
  docs: DocInfo[];
  /** Key of the document the right pane should show first. */
  active_doc: string;
  summary_path: string | null;
  mapping: MappingDoc;
  summary_exists: boolean;
  summary_html: string | null;
  /** Present whenever a summary is paired; empty content = no notes yet. */
  notes: NotesInfo | null;
}

export interface SaveOutcome {
  doc_hash: string;
  payload: DocumentPayload;
}

export interface ChangedEvent {
  kind: "doc" | "summary" | "notes";
  payload: DocumentPayload;
}

export interface ErrorEvent {
  kind: "doc" | "summary";
  message: string;
}

export const PRIORITY_LABEL: Record<Priority, string> = {
  must_read: "必读",
  suggested: "建议",
  optional: "可选",
};

export const STATUS_LABEL: Record<SourceStatus, string> = {
  matched: "已对应",
  shifted: "已移动",
  drifted: "已修改",
  stale: "失效",
};
