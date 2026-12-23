/**
 * ```diff 代码块 → 可折叠的两列对比视图（VS Code 风格：左删右增）。
 * 默认折叠为一条摘要（文件名 + 变更统计），点击展开。
 * 与 mermaid.ts / highlight.ts 同一套懒加载后处理模式；纯函数解析部分
 * 可单测。宽松解析：-/+ 后不要求空格，---/+++ 头取文件名，@@ hunk 头
 * 作为分隔行。
 */

export type CellKind = "del" | "add" | "ctx" | "empty" | "hunk";

export interface DiffCell {
  kind: CellKind;
  text: string;
}

export interface DiffRow {
  left: DiffCell;
  right: DiffCell;
}

export interface ParsedDiff {
  /** ---/+++ 头里的文件名（去 a//b/ 前缀），没有则为 null。 */
  file: string | null;
  rows: DiffRow[];
  additions: number;
  deletions: number;
}

type Line = { kind: "del" | "add" | "ctx" | "hunk"; text: string };

export function parseDiff(source: string): ParsedDiff {
  const rawLines = source.replace(/\r\n?/g, "\n").split("\n");
  let file: string | null = null;
  let additions = 0;
  let deletions = 0;
  const lines: Line[] = [];

  for (const line of rawLines) {
    if (line.startsWith("diff --git") || line.startsWith("index ")) continue;
    if (line.startsWith("--- ")) {
      file ??= cleanFileName(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      file = cleanFileName(line.slice(4)) ?? file;
      continue;
    }
    if (line.startsWith("\\ No newline") || line.startsWith("\\ 无换行")) continue;
    if (line.startsWith("@@")) {
      lines.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("-")) {
      deletions++;
      lines.push({ kind: "del", text: line.slice(1) });
      continue;
    }
    if (line.startsWith("+")) {
      additions++;
      lines.push({ kind: "add", text: line.slice(1) });
      continue;
    }
    // 空行与" "前缀都是上下文；顶格无前缀的行按上下文处理（手写 diff 常见）
    lines.push({ kind: "ctx", text: line.startsWith(" ") ? line.slice(1) : line });
  }
  // fence 首尾的空上下文行去掉
  while (lines.length > 0 && lines[0].kind === "ctx" && lines[0].text.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].kind === "ctx" && lines[lines.length - 1].text.trim() === "") {
    lines.pop();
  }

  const rows: DiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === "hunk") {
      const cell: DiffCell = { kind: "hunk", text: l.text };
      rows.push({ left: cell, right: cell });
      i++;
      continue;
    }
    if (l.kind === "del" || l.kind === "add") {
      // 收集连续删除块 + 紧随的连续新增块，zip 成同高两列（缺的一侧补空行）。
      const dels: string[] = [];
      const adds: string[] = [];
      while (i < lines.length && lines[i].kind === "del") dels.push(lines[i++].text);
      while (i < lines.length && lines[i].kind === "add") adds.push(lines[i++].text);
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k++) {
        rows.push({
          left: k < dels.length ? { kind: "del", text: dels[k] } : { kind: "empty", text: "" },
          right: k < adds.length ? { kind: "add", text: adds[k] } : { kind: "empty", text: "" },
        });
      }
      continue;
    }
    rows.push({ left: { kind: "ctx", text: l.text }, right: { kind: "ctx", text: l.text } });
    i++;
  }

  return { file, rows, additions, deletions };
}

function cleanFileName(raw: string): string | null {
  // "a/src/x.java" / "b/src/x.java" → "src/x.java"；去掉尾部时间戳列
  const name = raw.split("\t")[0].trim();
  const stripped = name.replace(/^[ab]\//, "");
  return stripped || null;
}

export function renderDiffBlocksIn(root: HTMLElement): void {
  root.querySelectorAll("pre > code").forEach((code) => {
    const cls = code.className;
    if (!/\b(?:language|lang)-(?:diff|patch)\b/.test(cls)) return;
    const pre = code.parentElement as HTMLElement;
    if (!pre || pre.dataset.lrDiff === "1") return;
    pre.dataset.lrDiff = "1";

    const parsed = parseDiff(code.textContent ?? "");
    pre.replaceWith(buildDiffView(parsed, pre.dataset.blockId));
  });
}

function buildDiffView(parsed: ParsedDiff, blockId?: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "lr-diff";
  if (blockId) wrap.dataset.blockId = blockId; // 保留锚点定位能力

  const head = document.createElement("button");
  head.className = "lr-diff-head";
  const caret = document.createElement("span");
  caret.className = "lr-diff-caret";
  caret.textContent = "▶";
  const title = document.createElement("span");
  title.className = "lr-diff-title";
  title.textContent = parsed.file ?? "代码变更";
  title.title = "点击展开/收起对比";
  const stat = document.createElement("span");
  stat.className = "lr-diff-stat";
  stat.innerHTML = `<span class="lr-diff-add">+${parsed.additions}</span><span class="lr-diff-del">−${parsed.deletions}</span>`;
  head.append(caret, title, stat);

  const body = document.createElement("div");
  body.className = "lr-diff-body";
  body.hidden = true;
  // 两栏各自独立堆叠与横向滚动（宽度固定各占一半）；缺失侧放等高占位行
  // 保持左右行对齐（白底空行，普通流布局无 grid 拉伸问题）。
  const colsWrap = document.createElement("div");
  colsWrap.className = "lr-diff-cols";
  const leftCol = document.createElement("div");
  leftCol.className = "lr-diff-col";
  const rightCol = document.createElement("div");
  rightCol.className = "lr-diff-col";
  const placeholder = (): HTMLElement => {
    // 注意类名不能叫 lr-empty——那是全局"空状态提示"的规则（padding 48px）。
    const el = document.createElement("div");
    el.className = "lr-diff-cell lr-diff-empty";
    return el;
  };
  for (const row of parsed.rows) {
    if (row.left.kind === "hunk") {
      for (const col of [leftCol, rightCol]) {
        const el = document.createElement("div");
        el.className = "lr-diff-cell lr-hunk";
        el.textContent = row.left.text;
        col.appendChild(el);
      }
      continue;
    }
    const cellOf = (cell: DiffCell): HTMLElement => {
      const el = document.createElement("div");
      el.className = `lr-diff-cell lr-${cell.kind}`;
      el.textContent = cell.text;
      return el;
    };
    leftCol.appendChild(row.left.kind === "empty" ? placeholder() : cellOf(row.left));
    rightCol.appendChild(row.right.kind === "empty" ? placeholder() : cellOf(row.right));
  }
  colsWrap.append(leftCol, rightCol);
  body.appendChild(colsWrap);

  head.addEventListener("click", () => {
    const open = !body.hidden;
    body.hidden = open;
    wrap.classList.toggle("open", !open);
  });

  wrap.append(head, body);
  return wrap;
}
