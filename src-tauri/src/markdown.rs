//! Markdown parsing: block registration + `data-block-id` / `data-note-type`
//! injection + HTML sanitizing (design §4.1, §4.5).
//!
//! comrak 1.4's `attributes` feature only applies to headings / code blocks /
//! inline elements and requires `unsafe`; there is no generic per-node render
//! hook (Paragraph/Item/BlockQuote/TableRow never receive node attributes).
//! We therefore render with `render.sourcepos = true` and deterministically
//! rewrite each `data-sourcepos` attribute into `data-block-id` /
//! `data-note-type` for the six registered block kinds, using a
//! (tag, sourcepos) map built from the same AST.

use std::collections::HashMap;

use comrak::nodes::{AstNode, NodeValue};
use comrak::{format_html, parse_document, Arena, Options};

use crate::matcher::{make_excerpt, make_hash, normalize, note_prefix_kind};
use crate::models::{BlockInfo, NoteType};

pub struct ParsedDoc {
    /// Sanitized HTML with block ids injected.
    pub html: String,
    /// Registered blocks in document order.
    pub blocks: Vec<BlockInfo>,
}

/// Byte offset of the start of every line (0-based index; line N is 1-based).
fn line_offsets(source: &[u8]) -> Vec<usize> {
    let mut offsets = vec![0usize];
    for (i, &b) in source.iter().enumerate() {
        if b == b'\n' {
            offsets.push(i + 1);
        }
    }
    offsets
}

fn byte_range(offsets: &[usize], start_line: usize, start_col: usize, end_line: usize, end_col: usize) -> (usize, usize) {
    let at = |line: usize, col: usize| -> usize {
        if line == 0 {
            return 0;
        }
        let base = offsets.get(line - 1).copied().unwrap_or(0);
        base + col.saturating_sub(1)
    };
    (at(start_line, start_col), at(end_line, end_col))
}

struct Ctx<'s> {
    lines: Vec<&'s str>,
    line_offsets: Vec<usize>,
    blocks: Vec<BlockInfo>,
    /// (tag name, "l:c-l:c") → block index.
    tag_map: HashMap<(String, String), usize>,
    /// (tag name, "l:c-l:c") → note type (note blockquotes only).
    note_map: HashMap<(String, String), NoteType>,
    /// True when inside a tight list item (paragraphs there have no <p>).
    tight_li_depth: usize,
}

impl<'s> Ctx<'s> {
    fn line_at(&self, line: usize) -> &'s str {
        self.lines.get(line.saturating_sub(1)).copied().unwrap_or("")
    }

    fn register(&mut self, node: &AstNode<'_>, kind: &'static str, tag: &str, text: &str) {
        let sp = node.data.borrow().sourcepos;
        let norm = normalize(text);
        if norm.is_empty() {
            return;
        }
        let id = format!("b_{}", self.blocks.len() + 1);
        let (start_byte, end_byte) = byte_range(
            &self.line_offsets,
            sp.start.line,
            sp.start.column,
            sp.end.line,
            sp.end.column,
        );
        let block = BlockInfo {
            id: id.clone(),
            kind,
            start_line: sp.start.line,
            end_line: sp.end.line,
            start_byte,
            end_byte,
            excerpt: make_excerpt(&norm),
            norm_hash: make_hash(&norm),
            norm_text: norm,
        };
        let idx = self.blocks.len();
        self.blocks.push(block);
        self.tag_map
            .insert((tag.to_string(), format!("{}", sp)), idx);
    }
}

/// Concatenated inline text of a subtree (Text + inline Code).
fn inline_text<'a>(node: &'a AstNode<'a>) -> String {
    let mut out = String::new();
    for d in node.descendants() {
        match &d.data.borrow().value {
            NodeValue::Text(t) => {
                out.push_str(t);
                out.push(' ');
            }
            NodeValue::Code(c) => {
                out.push_str(&c.literal);
                out.push(' ');
            }
            _ => {}
        }
    }
    out
}

/// Structured text for a ListItem: its direct paragraphs only — nested lists
/// and blockquotes register as their own blocks and must not drift this one.
fn list_item_text<'a>(node: &'a AstNode<'a>) -> String {
    let mut out = String::new();
    for child in node.children() {
        if matches!(child.data.borrow().value, NodeValue::Paragraph) {
            out.push_str(&inline_text(child));
        }
    }
    out
}

/// Structured text for a BlockQuote: inner paragraphs and nested lists, but
/// NOT nested (non-note) blockquotes and NOT note subtrees.
fn blockquote_text<'a>(node: &'a AstNode<'a>) -> String {
    let mut out = String::new();
    fn walk<'a>(node: &'a AstNode<'a>, out: &mut String) {
        for child in node.children() {
            match &child.data.borrow().value {
                NodeValue::BlockQuote => {
                    // Nested quotes register separately; skip here.
                }
                NodeValue::List(_) => walk(child, out),
                NodeValue::Paragraph => out.push_str(&inline_text(child)),
                _ => walk(child, out),
            }
        }
    }
    walk(node, &mut out);
    out
}

/// Note type of a blockquote based on the ORIGINAL source line prefix
/// (design §3.3: decide from the raw line, not from comrak's interpretation).
fn quote_note_type<'s>(ctx: &Ctx<'s>, line: usize, col: usize) -> Option<NoteType> {
    let raw = ctx.line_at(line);
    let from_col = if col > 0 && col <= raw.len() {
        &raw[col - 1..]
    } else {
        raw
    };
    note_prefix_kind(from_col)
}

fn walk<'s, 'a>(node: &'a AstNode<'a>, ctx: &mut Ctx<'s>) {
    let value = node.data.borrow().value.clone();
    match value {
        NodeValue::Document => {
            for child in node.children() {
                walk(child, ctx);
            }
        }
        NodeValue::Heading(h) => {
            let tag = format!("h{}", h.level);
            ctx.register(node, "heading", &tag, &inline_text(node));
        }
        NodeValue::CodeBlock(cb) => {
            ctx.register(node, "code", "pre", &cb.literal);
        }
        NodeValue::TableRow(_) => {
            ctx.register(node, "table_row", "tr", &inline_text(node));
        }
        NodeValue::BlockQuote => {
            let sp = node.data.borrow().sourcepos;
            if let Some(note) = quote_note_type(ctx, sp.start.line, sp.start.column) {
                // Note blockquote: semantic styling, never a block, and its
                // content never participates in fingerprints.
                ctx.note_map
                    .insert(("blockquote".to_string(), format!("{}", sp)), note);
                return;
            }
            ctx.register(node, "blockquote", "blockquote", &blockquote_text(node));
            for child in node.children() {
                walk(child, ctx);
            }
        }
        NodeValue::List(l) => {
            let was = ctx.tight_li_depth;
            if l.tight {
                ctx.tight_li_depth += 1;
            }
            for child in node.children() {
                walk(child, ctx);
            }
            ctx.tight_li_depth = was;
        }
        NodeValue::Item(_) | NodeValue::TaskItem(_) => {
            ctx.register(node, "list_item", "li", &list_item_text(node));
            for child in node.children() {
                walk(child, ctx);
            }
        }
        NodeValue::Paragraph => {
            if ctx.tight_li_depth > 0 {
                // Tight-list items render no <p>; the <li> is the block.
                return;
            }
            ctx.register(node, "paragraph", "p", &inline_text(node));
        }
        _ => {
            for child in node.children() {
                walk(child, ctx);
            }
        }
    }
}

/// Rewrite `data-sourcepos="…"` attributes:
/// - on registered block tags → `data-block-id="b_N"` (or `data-note-type`
///   for note blockquotes),
/// - `item_map` keys → additional `data-item-id` (summary document mode),
/// - everywhere else (inline spans, td, …) → removed.
fn inject_attributes(
    html: &str,
    tag_map: &HashMap<(String, String), usize>,
    note_map: &HashMap<(String, String), NoteType>,
    item_map: &HashMap<(String, String), String>,
) -> String {
    let needle = "data-sourcepos=\"";
    let mut out = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(pos) = rest.find(needle) {
        let value_start = pos + needle.len();
        let Some(value_len) = rest[value_start..].find('"') else {
            // Unterminated (shouldn't happen) — append the remainder verbatim.
            out.push_str(rest);
            return out;
        };
        let value = &rest[value_start..value_start + value_len];

        // Find this tag's opening '<' by scanning backwards over the tag name.
        let before = &rest[..pos];
        let Some(tag_rel_end) = before.rfind('<') else {
            out.push_str(&rest[..value_start + value_len + 1]);
            rest = &rest[value_start + value_len + 1..];
            continue;
        };
        let tag_name: String = before[tag_rel_end + 1..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect();

        let attr_start = pos.saturating_sub(1); // include the leading space
        let attr_end = value_start + value_len + 1;

        let key = (tag_name.clone(), value.to_string());
        out.push_str(&rest[..attr_start]);
        if let Some(idx) = tag_map.get(&key) {
            out.push_str(&format!(" data-block-id=\"b_{}\"", idx + 1));
        } else if tag_name == "blockquote" {
            if let Some(note) = note_map.get(&key) {
                out.push_str(&format!(" data-note-type=\"{}\"", note.as_str()));
            }
        }
        if let Some(item_id) = item_map.get(&key) {
            out.push_str(&format!(" data-item-id=\"{}\"", item_id));
        }
        rest = &rest[attr_end..];
    }
    out.push_str(rest);
    out
}

/// 把摘要开头的 YAML front matter 各行置空（保留行号，供 markers 对齐），
/// 避免 `lanread:` 等键被当作正文渲染出来。
fn strip_frontmatter_for_render(source: &str) -> String {
    let lines: Vec<&str> = source.lines().collect();
    if lines.first().map(|l| l.trim()) != Some("---") {
        return source.to_string();
    }
    let mut out: Vec<String> = Vec::with_capacity(lines.len());
    let mut in_fm = true;
    for (i, l) in lines.iter().enumerate() {
        if in_fm {
            // 第一行的 "---" 是围栏开头，不能当作围栏结束。
            out.push(String::new());
            if i > 0 && l.trim() == "---" {
                in_fm = false;
            }
            continue;
        }
        out.push((*l).to_string());
    }
    out.join("\n")
}

fn sanitize(html: &str) -> String {
    let mut builder = ammonia::Builder::default();
    builder.generic_attributes(
        ["class", "id", "data-block-id", "data-note-type", "data-item-id"]
            .into_iter()
            .collect(),
    );
    // Summary anchors ([¶](lanread://L…)) must survive sanitizing.
    builder.url_schemes(["http", "https", "mailto", "lanread"].into_iter().collect());
    builder.clean(html).to_string()
}

/// Parse Markdown source into (sanitized HTML with block ids, block list).
pub fn parse(source: &str) -> ParsedDoc {
    // Strip a leading BOM for parsing only (the raw content keeps it for
    // editing round-trips).
    let source_trimmed = source.strip_prefix('\u{feff}').unwrap_or(source);
    let bytes = source_trimmed.as_bytes();

    let mut options = Options::default();
    options.extension.table = true;
    options.extension.strikethrough = true;
    options.extension.tasklist = true;
    options.extension.autolink = true;
    options.render.sourcepos = true;
    // Keep raw HTML in the output; ammonia below whitelist-filters it.
    options.render.r#unsafe = true;

    let arena = Arena::new();
    let root = parse_document(&arena, source_trimmed, &options);

    let mut ctx = Ctx {
        lines: source_trimmed.lines().collect(),
        line_offsets: line_offsets(bytes),
        blocks: Vec::new(),
        tag_map: HashMap::new(),
        note_map: HashMap::new(),
        tight_li_depth: 0,
    };
    walk(root, &mut ctx);

    let mut rendered = String::new();
    format_html(root, &options, &mut rendered).expect("comrak HTML rendering");
    let raw_html = rendered;

    let injected = inject_attributes(&raw_html, &ctx.tag_map, &ctx.note_map, &HashMap::new());
    #[cfg(test)]
    if std::env::var("LANREAD_DEBUG_HTML").is_ok() {
        eprintln!("RAW: {}", raw_html);
        eprintln!("INJ: {}", injected);
    }
    let html = sanitize(&injected);

    ParsedDoc {
        html,
        blocks: ctx.blocks,
    }
}

/// Render a summary document as readable HTML, marking anchor-bearing blocks
/// with `data-item-id` so the left pane can wire interactions per entry.
///
/// `markers` = (start_line, end_line, item_id), 1-based inclusive summary
/// line ranges. A block node whose START line falls inside a marker range
/// gets the marker (start-line matching keeps loose list items — whose
/// <li> spans blank-line-separated paragraphs — marked).
pub fn render_with_markers(source: &str, markers: &[(usize, usize, String)]) -> String {
    let source_trimmed = strip_frontmatter_for_render(
        source.strip_prefix('\u{feff}').unwrap_or(source),
    );

    let mut options = Options::default();
    options.extension.table = true;
    options.extension.strikethrough = true;
    options.extension.tasklist = true;
    options.extension.autolink = true;
    options.render.sourcepos = true;
    options.render.r#unsafe = true;

    let arena = Arena::new();
    let root = parse_document(&arena, &source_trimmed, &options);

    let mut item_map: HashMap<(String, String), String> = HashMap::new();
    for node in root.descendants() {
        let value = node.data.borrow().value.clone();
        let tag: Option<String> = match &value {
            NodeValue::Heading(h) => Some(format!("h{}", h.level)),
            NodeValue::Paragraph => Some("p".to_string()),
            NodeValue::Item(_) | NodeValue::TaskItem(_) => Some("li".to_string()),
            NodeValue::CodeBlock(_) => Some("pre".to_string()),
            NodeValue::BlockQuote => Some("blockquote".to_string()),
            NodeValue::TableRow(_) => Some("tr".to_string()),
            _ => None,
        };
        let Some(tag) = tag else { continue };
        let sp = node.data.borrow().sourcepos;
        if sp.start.line == 0 {
            continue;
        }
        for (start, end, id) in markers {
            if sp.start.line >= *start && sp.start.line <= *end {
                item_map.insert((tag, format!("{}", sp)), id.clone());
                break;
            }
        }
    }

    let mut rendered = String::new();
    format_html(root, &options, &mut rendered).expect("comrak HTML rendering");
    let injected = inject_attributes(&rendered, &HashMap::new(), &HashMap::new(), &item_map);
    sanitize(&injected)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(doc: &ParsedDoc) -> Vec<&str> {
        doc.blocks.iter().map(|b| b.id.as_str()).collect()
    }

    fn find<'a>(doc: &'a ParsedDoc, id: &str) -> &'a BlockInfo {
        doc.blocks.iter().find(|b| b.id == id).expect("block")
    }

    #[test]
    fn registers_all_six_kinds() {
        let src = "# 标题\n\n一段正文。\n\n```rust\nfn main() {}\n```\n\n> 引用内容\n\n- 列表项甲\n- 列表项乙\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
        let doc = parse(src);
        let kinds: Vec<&str> = doc.blocks.iter().map(|b| b.kind).collect();
        assert!(kinds.contains(&"heading"));
        assert!(kinds.contains(&"paragraph"));
        assert!(kinds.contains(&"code"));
        assert!(kinds.contains(&"blockquote"));
        assert!(kinds.contains(&"list_item"));
        assert!(kinds.contains(&"table_row"));
    }

    #[test]
    fn block_ids_inject_into_html() {
        let src = "# 标题\n\n一段正文。\n\n- 项目一\n- 项目二\n";
        let doc = parse(src);
        assert!(doc.html.contains("<h1 data-block-id="), "{}", doc.html);
        assert!(doc.html.contains("<p data-block-id="), "{}", doc.html);
        assert!(doc.html.contains("<li data-block-id="), "{}", doc.html);
        assert!(!doc.html.contains("data-sourcepos"), "{}", doc.html);
        // Sequential ids in document order.
        assert_eq!(ids(&doc)[0], "b_1");
    }

    #[test]
    fn cjk_byte_ranges_are_correct() {
        let src = "第一段中文内容。\n\n第二段中文内容，更长一些。";
        let doc = parse(src);
        let b1 = find(&doc, "b_1");
        let b2 = find(&doc, "b_2");
        assert_eq!(b1.start_line, 1);
        assert_eq!(b1.end_line, 1);
        assert_eq!(b2.start_line, 3);
        assert_eq!(b2.end_line, 3);
        // First block starts at byte 0; second block starts at the byte
        // offset of line 3 (line 1 + "\n\n" = 8 + 2 bytes... each CJK char is
        // 3 bytes: 8 chars = 24 bytes, + "\n\n" = 26).
        assert_eq!(b1.start_byte, 0);
        assert_eq!(b2.start_byte, 26);
    }

    #[test]
    fn note_quotes_get_semantic_type_and_are_not_blocks() {
        let src = "> ! 这一结论存疑\n\n> ? 为什么这里成立\n\n> * 关键洞察\n\n> 普通引用\n\n正文段落。\n";
        let doc = parse(src);
        assert!(doc.html.contains("data-note-type=\"doubt\""), "{}", doc.html);
        assert!(doc.html.contains("data-note-type=\"question\""), "{}", doc.html);
        assert!(doc.html.contains("data-note-type=\"insight\""), "{}", doc.html);
        // Plain quote stays a plain blockquote without note type.
        let bq = doc.html.matches("<blockquote").count();
        assert_eq!(bq, 4, "{}", doc.html);
        // Notes are not registered as blocks.
        assert!(doc.blocks.iter().all(|b| b.kind != "blockquote" || b.norm_text.contains("普通引用")));
        assert_eq!(
            doc.blocks.iter().filter(|b| b.kind == "blockquote").count(),
            1
        );
    }

    #[test]
    fn tight_list_items_are_blocks_without_paragraphs() {
        let src = "- 甲\n- 乙\n\n外层段落\n";
        let doc = parse(src);
        // Two li blocks + one paragraph; no nested p registration.
        assert_eq!(doc.blocks.iter().filter(|b| b.kind == "list_item").count(), 2);
        assert_eq!(doc.blocks.iter().filter(|b| b.kind == "paragraph").count(), 1);
    }

    #[test]
    fn loose_list_paragraphs_register_innermost() {
        let src = "外层段落\n\n- 项目甲\n\n  项目甲的松散段落。\n";
        let doc = parse(src);
        // "项目甲的松散段落。" registers as a paragraph inside the li.
        assert!(doc
            .blocks
            .iter()
            .any(|b| b.kind == "paragraph" && b.norm_text.contains("松散段落")));
    }

    #[test]
    fn sanitizing_removes_dangerous_html() {
        let src = "前文<br>中文<img src=x onerror=alert(1)><script>alert(2)</script>\n\n<a href=\"javascript:alert(3)\">链接</a>\n";
        let doc = parse(src);
        assert!(!doc.html.contains("<script"), "{}", doc.html);
        assert!(!doc.html.contains("onerror"), "{}", doc.html);
        assert!(!doc.html.contains("javascript:"), "{}", doc.html);
        assert!(doc.html.contains("<br"), "{}", doc.html);
        assert!(doc.html.contains("<img"), "{}", doc.html);
        // Block ids survive sanitizing.
        assert!(doc.html.contains("data-block-id"), "{}", doc.html);
    }

    #[test]
    fn code_block_sourcepos_lands_on_pre() {
        let src = "```python\nprint('hi')\n```\n";
        let doc = parse(src);
        assert!(doc.html.contains("<pre data-block-id="), "{}", doc.html);
        assert_eq!(doc.blocks[0].kind, "code");
    }

    #[test]
    fn bold_blockquote_is_a_normal_block_not_a_note() {
        // `> **加粗**` 是普通引用（R26 类整改文档的常见写法），可锚定。
        let src = "> **实施修订**：移除告警\n\n正文段落。\n";
        let doc = parse(src);
        assert!(!doc.html.contains("data-note-type"), "{}", doc.html);
        assert!(doc.blocks.iter().any(|b| b.kind == "blockquote" && b.norm_text.contains("实施修订")));
        assert!(doc.html.contains("<blockquote data-block-id="), "{}", doc.html);
    }

    #[test]
    fn bom_is_ignored_for_parsing() {
        let src = "\u{feff}# 标题\n\n正文。\n";
        let doc = parse(src);
        assert!(doc.html.contains("<h1 data-block-id="), "{}", doc.html);
    }

    #[test]
    fn render_with_markers_marks_entries_and_keeps_lanread_links() {
        let src = "## 主题\n\n- [必读] 要点一 [¶](lanread://L7)\n- 要点二无锚点\n\n正文段落。\n\n<script>alert(1)</script>\n";
        let html = render_with_markers(src, &[(3, 3, "s1".to_string())]);
        assert!(html.contains("data-item-id=\"s1\""), "{}", html);
        // The unmarked sibling item carries no marker.
        assert_eq!(html.matches("data-item-id").count(), 1, "{}", html);
        // lanread:// hrefs survive sanitizing.
        assert!(html.contains("lanread://L7"), "{}", html);
        assert!(!html.contains("<script"), "{}", html);
        assert!(!html.contains("data-sourcepos"), "{}", html);
    }

    #[test]
    fn render_with_markers_covers_loose_list_item_range() {
        // Loose item: the <li> starts on the entry's first line even though
        // it spans blank-separated continuation paragraphs.
        let src = "- 例子一：要点。 [¶](lanread://L1)\n\n  续行段落也属于该条目。\n\n普通段落。\n";
        let html = render_with_markers(src, &[(1, 3, "s1".to_string())]);
        assert!(html.contains("data-item-id=\"s1\""), "{}", html);
    }

    #[test]
    fn adding_a_note_line_does_not_change_fingerprints() {
        let before = parse("正文段落内容。\n");
        let after = parse("正文段落内容。\n\n> ! 新增的质疑\n");
        assert_eq!(
            before.blocks[0].norm_hash, after.blocks[0].norm_hash,
            "note lines must not affect neighbor fingerprints"
        );
    }
}
