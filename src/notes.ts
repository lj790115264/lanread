/**
 * 个人笔记旁车文件 `<stem>.notes.md`：整份自由 Markdown（一份文档一份笔记，
 * 不按条目分节），文件内容完全归用户所有。
 *
 * 与导读条目的关联以内联锚点表示：`[¶](lanread://s/<item_key>)`，插在所选中
 * 文字的末尾（与摘要文件 `[¶](lanread://L12)` 的锚点语言对称）。键用 item_key
 * （摘要重生成后稳定）；¶ 显示文本与位置无关，永不失效。
 */

/** 笔记内联锚点（key = item_key）。 */
export const NOTE_ANCHOR_RE = /\[¶\]\(lanread:\/\/s\/([^\s)]+)\)/g;

export function makeNoteAnchor(itemKey: string): string {
  return `[¶](lanread://s/${itemKey})`;
}

/** 笔记中出现过关联锚点的 item_key 集合。 */
export function extractNoteKeys(text: string): Set<string> {
  const keys = new Set<string>();
  for (const m of text.matchAll(NOTE_ANCHOR_RE)) {
    keys.add(m[1]);
  }
  return keys;
}

export interface NoteAnchorHit {
  /** 锚点在整份文本中的 `[` 起始与 `)` 结束（字节偏移 = JS 字符串下标）。 */
  start: number;
  end: number;
  key: string;
}

/** 找某条目在笔记中的第一个锚点（供点击导读条目后反向定位）。 */
export function findNoteAnchor(text: string, itemKey: string): NoteAnchorHit | null {
  const needle = `lanread://s/${itemKey})`;
  const linkStart = text.indexOf(needle);
  if (linkStart < 0) return null;
  const bracket = text.lastIndexOf("[¶](", linkStart);
  if (bracket < 0) return null;
  return { start: bracket, end: linkStart + needle.length, key: itemKey };
}
