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
  pinned: boolean;
  manual_override: boolean;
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
}

export interface MappingDoc {
  schema_version: number;
  doc_path: string;
  summary_path: string;
  doc_hash: string;
  generated_at: string;
  topics: Topic[];
  items: Item[];
  ui_state: UiState;
}

export interface DocumentPayload {
  doc_path: string;
  summary_path: string | null;
  doc_hash: string;
  content: string;
  html: string;
  blocks: BlockInfo[];
  mapping: MappingDoc;
  summary_exists: boolean;
  /** Summary rendered as a readable document (data-item-id marked). */
  summary_html: string | null;
}

export interface SaveOutcome {
  doc_hash: string;
  payload: DocumentPayload;
}

export interface ChangedEvent {
  kind: "doc" | "summary";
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
