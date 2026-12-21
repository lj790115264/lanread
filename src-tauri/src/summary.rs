//! Summary document import: front matter, section grouping, priority tags,
//! and `lanread://L…` anchor extraction (the skill output contract).

use crate::matcher::{make_hash, normalize, source_from_anchor};
use crate::models::{BlockInfo, Item, Priority, Topic};

#[derive(Debug, Clone, PartialEq)]
pub struct LineAnchor {
    pub start: usize,
    pub end: usize,
}

impl LineAnchor {
    pub fn label(&self) -> String {
        if self.start == self.end {
            format!("L{}", self.start)
        } else {
            format!("L{}-L{}", self.start, self.end)
        }
    }
}

#[derive(Debug, Clone)]
pub struct RawEntry {
    pub section: String,
    pub text: String,
    pub priority: Priority,
    pub anchors: Vec<LineAnchor>,
    /// 1-based inclusive line range of this entry INSIDE the summary file —
    /// used to mark the entry's element when rendering the summary as a
    /// readable document (data-item-id injection).
    pub start_line: usize,
    pub end_line: usize,
}

#[derive(Debug, Clone)]
pub struct ParsedSummary {
    /// `lanread.source` front matter value (may be relative).
    pub source_hint: Option<String>,
    pub entries: Vec<RawEntry>,
}

/// Parse one anchor token body after "lanread://" or "#L", e.g.
/// "L12-L18", "L12", "L12-L18,L40", "12-18". Returns 1-based inclusive
/// ranges; invalid tokens are skipped.
pub fn parse_anchor_body(body: &str) -> Vec<LineAnchor> {
    let mut out = Vec::new();
    let cleaned = body.trim_end_matches(|c: char| c == ')' || c == '.' || c == '，' || c == ',');
    for token in cleaned.split([',', '，']) {
        let token = token.trim();
        let token = token.strip_prefix('L').or(token.strip_prefix('l')).unwrap_or(token);
        let (s, e) = match token.split_once(['-', '–', '—', '~']) {
            Some((a, b)) => {
                let b = b.strip_prefix('L').or(b.strip_prefix('l')).unwrap_or(b);
                match (a.trim().parse::<usize>(), b.trim().parse::<usize>()) {
                    (Ok(a), Ok(b)) => (a.min(b), a.max(b)),
                    _ => continue,
                }
            }
            None => match token.trim().parse::<usize>() {
                Ok(n) => (n, n),
                Err(_) => continue,
            },
        };
        if s >= 1 {
            let anchor = LineAnchor { start: s, end: e };
            if out.last() != Some(&anchor) {
                out.push(anchor);
            }
        }
    }
    out
}

/// Extract all anchors from a line: `[¶](lanread://L12-L18)` forms, comma
/// lists inside one href, and `#L12-L18` fragments. All index advances are
/// `find`-based so they always land on char boundaries (CJK-safe).
pub fn extract_anchors(line: &str) -> Vec<LineAnchor> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while from < line.len() {
        let rest = &line[from..];
        let hit = rest
            .find("lanread://")
            .map(|p| (p, "lanread://"))
            .or_else(|| rest.find("#L").map(|p| (p, "#L")))
            .or_else(|| rest.find("#l").map(|p| (p, "#L")));
        let Some((rel, marker)) = hit else { break };
        let at = from + rel;
        let after = &line[at + marker.len()..];
        let body: String = after
            .chars()
            .take_while(|c| !c.is_whitespace() && *c != ')' && *c != ']' && *c != '(')
            .collect();
        out.extend(parse_anchor_body(&body));
        from = at + marker.len() + body.len();
    }
    // A markdown link like [#L7](#L7) contains the anchor twice (text +
    // href); sort by document position and drop duplicates.
    out.sort_by_key(|a| (a.start, a.end));
    out.dedup();
    out
}

/// Remove `[text](lanread://…)` / `[text](#L…)` anchor links from a line,
/// keeping `text`.
pub fn strip_anchor_links(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut from = 0usize;
    while from < line.len() {
        let rest = &line[from..];
        let Some(open_rel) = rest.find('[') else {
            out.push_str(rest);
            break;
        };
        let open = from + open_rel;
        let after_open = &line[open + 1..];
        let Some(close_rel) = after_open.find(']') else {
            out.push_str(&line[from..]);
            break;
        };
        let close = open + 1 + close_rel;
        let after_close = &line[close + 1..];
        if let Some(paren_rel) = after_close.find('(') {
            if paren_rel == 0 {
                if let Some(end_rel) = after_close[1..].find(')') {
                    let href = &after_close[1..1 + end_rel];
                    if href.contains("lanread://") || href.starts_with("#L") || href.starts_with("#l") {
                        out.push_str(&line[from..open]);
                        // Keep the link text unless it is the bare anchor
                        // glyph "¶" (pure meta, not content).
                        let text = &line[open + 1..close];
                        if text.trim() != "¶" {
                            out.push_str(text);
                        }
                        from = close + 2 + end_rel + 1;
                        continue;
                    }
                }
            }
        }
        // Not an anchor link: keep text up to and including this '['.
        out.push_str(&line[from..=open]);
        from = open + 1;
    }
    out
}

fn parse_priority(text: &str) -> (Priority, &str) {
    for (tag, p) in [
        ("[必读]", Priority::MustRead),
        ("[建议]", Priority::Suggested),
        ("[可选]", Priority::Optional),
        ("[must]", Priority::MustRead),
        ("[suggested]", Priority::Suggested),
        ("[optional]", Priority::Optional),
    ] {
        if let Some(rest) = text.strip_prefix(tag) {
            return (p, rest.trim_start());
        }
    }
    (Priority::Suggested, text)
}

fn heading_level(line: &str) -> Option<(usize, String)> {
    let hashes = line.chars().take_while(|&c| c == '#').count();
    if (1..=3).contains(&hashes) {
        let rest = &line[hashes..];
        if let Some(after) = rest.strip_prefix(' ') {
            return Some((hashes, after.trim().trim_end_matches('#').trim().to_string()));
        }
    }
    None
}

/// Parse a summary Markdown document into raw entries.
pub fn parse_summary(content: &str) -> ParsedSummary {
    let content = content.strip_prefix('\u{feff}').unwrap_or(content);
    let lines: Vec<&str> = content.lines().collect();
    let mut source_hint = None;
    let mut entries = Vec::new();
    let mut section = String::from("总结");
    let mut section_seen = false;

    let mut i = 0usize;

    // Front matter: `---` … `---`; accept `source:` under any indent (inside
    // the optional `lanread:` block).
    if lines.first().map(|l| l.trim()) == Some("---") {
        i = 1;
        while i < lines.len() && lines[i].trim() != "---" {
            let l = lines[i].trim();
            if let Some(value) = l.strip_prefix("source:").or_else(|| l.strip_prefix("source :")) {
                let v = value.trim().trim_matches(['"', '\'']);
                if !v.is_empty() {
                    source_hint = Some(v.to_string());
                }
            }
            i += 1;
        }
        i += 1; // skip the closing ---
    }

    let mut paragraph: Vec<String> = Vec::new();
    let mut para_start: Option<usize> = None; // 0-based index of first paragraph line
    let flush_paragraph = |paragraph: &mut Vec<String>,
                              para_start: &mut Option<usize>,
                              section: &str,
                              entries: &mut Vec<RawEntry>,
                              end_line: usize| {
        if paragraph.is_empty() {
            *para_start = None;
            return;
        }
        let joined = paragraph.join(" ");
        let anchors = extract_anchors(&joined);
        if !anchors.is_empty() {
            let clean = strip_anchor_links(&joined);
            let (priority, rest) = parse_priority(clean.trim());
            let start_line = para_start.map(|s| s + 1).unwrap_or(end_line);
            entries.push(RawEntry {
                section: section.to_string(),
                text: normalize(rest),
                priority,
                anchors,
                start_line,
                end_line,
            });
        }
        paragraph.clear();
        *para_start = None;
    };

    let mut in_fence = false;
    while i < lines.len() {
        let line = lines[i];

        if line.trim_start().starts_with("```") {
            in_fence = !in_fence;
            // 1-based end = i (lines[i-1] is the last paragraph line).
            flush_paragraph(&mut paragraph, &mut para_start, &section, &mut entries, i);
            i += 1;
            continue;
        }
        if in_fence {
            i += 1;
            continue;
        }

        if let Some((_, title)) = heading_level(line) {
            flush_paragraph(&mut paragraph, &mut para_start, &section, &mut entries, i);
            section = title;
            section_seen = true;
            i += 1;
            continue;
        }

        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush_paragraph(&mut paragraph, &mut para_start, &section, &mut entries, i);
            i += 1;
            continue;
        }

        // List item?
        let indent = line.len() - line.trim_start().len();
        if let Some(rest) = trimmed.strip_prefix("- ").or(trimmed.strip_prefix("* ")).or(trimmed.strip_prefix("+ ")) {
            flush_paragraph(&mut paragraph, &mut para_start, &section, &mut entries, i);

            // Collect continuation lines (more-indented, non-list, non-blank).
            let mut text = rest.to_string();
            let mut j = i + 1;
            while j < lines.len() {
                let l2 = lines[j];
                let t2 = l2.trim();
                if t2.is_empty() || t2.starts_with("- ") || t2.starts_with("* ") || t2.starts_with("+ ")
                    || heading_level(l2).is_some() || t2.starts_with("```")
                {
                    break;
                }
                let ind2 = l2.len() - l2.trim_start().len();
                if ind2 <= indent {
                    break;
                }
                text.push(' ');
                text.push_str(t2);
                j += 1;
            }

            let anchors = extract_anchors(&text);
            if !anchors.is_empty() {
                let clean = strip_anchor_links(&text);
                let (priority, rest2) = parse_priority(clean.trim());
                entries.push(RawEntry {
                    section: section.clone(),
                    text: normalize(rest2),
                    priority,
                    anchors,
                    start_line: i + 1,
                    end_line: j,
                });
            }
            i = j;
            continue;
        }

        if para_start.is_none() {
            para_start = Some(i);
        }
        paragraph.push(trimmed.to_string());
        i += 1;
    }
    flush_paragraph(&mut paragraph, &mut para_start, &section, &mut entries, lines.len());

    if !section_seen {
        // Keep the implicit default section name.
    }

    ParsedSummary {
        source_hint,
        entries,
    }
}

/// Build topics + items (ids t1.., s1..) from parsed entries, binding each
/// anchor to the current blocks right away (fresh anchors always start as
/// `matched`; later edits go through the 4-level matcher).
pub fn build_structure(parsed: &ParsedSummary, blocks: &[BlockInfo]) -> (Vec<Topic>, Vec<Item>) {
    let mut topics: Vec<Topic> = Vec::new();
    let mut items: Vec<Item> = Vec::new();

    let mut topic_index: HashMap<String, String> = HashMap::new();
    let mut next_topic = 1usize;
    let mut next_item = 1usize;

    let ensure_topic = |topics: &mut Vec<Topic>,
                        index: &mut HashMap<String, String>,
                        next_topic: &mut usize,
                        title: &str|
     -> String {
        if let Some(id) = index.get(title) {
            return id.clone();
        }
        let id = format!("t{}", *next_topic);
        *next_topic += 1;
        index.insert(title.to_string(), id.clone());
        topics.push(Topic {
            id: id.clone(),
            title: title.to_string(),
            priority: Priority::Optional,
        });
        id
    };

    for entry in &parsed.entries {
        let topic_id = ensure_topic(&mut topics, &mut topic_index, &mut next_topic, &entry.section);
        // Key on (topic, normalized text) ONLY — regenerated summaries almost
        // always shift anchor lines, so anchors must not participate: the
        // same bullet text keeps its pin / manual_override across re-imports.
        let item_key = make_hash(&format!("{}|{}", entry.section, normalize(&entry.text)));
        let id = format!("s{}", next_item);
        next_item += 1;
        let sources = entry
            .anchors
            .iter()
            .map(|a| source_from_anchor(blocks, a.start, a.end, &a.label()))
            .collect();
        items.push(Item {
            id,
            item_key,
            topic_id,
            priority: entry.priority,
            summary: entry.text.clone(),
            sources,
            pinned: false,
            manual_override: false,
        });
    }

    // Topic priority = highest of its items.
    for topic in topics.iter_mut() {
        if let Some(p) = items
            .iter()
            .filter(|i| i.topic_id == topic.id)
            .map(|i| i.priority)
            .max_by_key(|p| p.rank())
        {
            topic.priority = p;
        }
    }

    (topics, items)
}

use std::collections::HashMap;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_front_matter_and_entries() {
        let content = "---\nlanread:\n  source: ./离散数学-偏序.md\n---\n## 核心结论与前提\n\n- [必读] 偏序集的定义依赖三条公理。\n  [¶](lanread://L12-L18)\n- [必读] Hasse 图简化偏序可视化。\n  [¶](lanread://L40-L47) [¶](lanread://L61)\n\n## 易错点\n\n- [建议] 极大元与最大元的区别。\n  [¶](lanread://L133-L141)\n";
        let parsed = parse_summary(content);
        assert_eq!(parsed.source_hint.as_deref(), Some("./离散数学-偏序.md"));
        assert_eq!(parsed.entries.len(), 3);
        assert_eq!(parsed.entries[0].section, "核心结论与前提");
        assert_eq!(parsed.entries[0].priority, Priority::MustRead);
        assert_eq!(parsed.entries[0].anchors.len(), 1);
        assert_eq!(parsed.entries[0].anchors[0].start, 12);
        assert_eq!(parsed.entries[0].anchors[0].end, 18);
        assert_eq!(parsed.entries[1].anchors.len(), 2);
        assert_eq!(parsed.entries[2].section, "易错点");

        let (topics, items) = build_structure(&parsed, &[]);
        assert_eq!(topics.len(), 2);
        assert_eq!(items.len(), 3);
        assert_eq!(topics[0].priority, Priority::MustRead);
        assert!(items[0].summary.contains("三条公理"));
        assert!(!items[0].summary.contains("¶"));
    }

    #[test]
    fn parses_hash_fragments_and_single_lines() {
        assert_eq!(
            extract_anchors("见 [#L7](#L7) 说明"),
            vec![LineAnchor { start: 7, end: 7 }]
        );
        assert_eq!(
            parse_anchor_body("L12-L18,L40"),
            vec![
                LineAnchor { start: 12, end: 18 },
                LineAnchor { start: 40, end: 40 }
            ]
        );
    }

    #[test]
    fn paragraphs_with_anchors_are_entries() {
        let content = "## 主题\n\n这是一段直接带锚点的总结文字 [¶](lanread://L3)。无锚段落不算。\n";
        let parsed = parse_summary(content);
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].anchors[0].start, 3);
        assert!(parsed.entries[0].text.contains("总结文字"));
    }

    #[test]
    fn fences_are_skipped() {
        let content = "## 主题\n\n```md\n- [必读] 代码里的示例 [¶](lanread://L99)\n```\n\n真条目 [¶](lanread://L5)\n";
        let parsed = parse_summary(content);
        assert_eq!(parsed.entries.len(), 1);
        assert_eq!(parsed.entries[0].anchors[0].start, 5);
    }

    #[test]
    fn anchor_links_stripped_but_text_kept() {
        let clean = strip_anchor_links("要点一 [¶](lanread://L12-L18) 要点二");
        assert_eq!(clean, "要点一  要点二");
        let named = strip_anchor_links("见 [原文第三段](lanread://L3) 说明");
        assert_eq!(named, "见 原文第三段 说明");
    }

    #[test]
    fn default_priority_when_missing() {
        let content = "## 主题\n\n无标记条目 [¶](lanread://L4)\n";
        let parsed = parse_summary(content);
        assert_eq!(parsed.entries[0].priority, Priority::Suggested);
    }

    #[test]
    fn entries_record_line_ranges() {
        let content = "---\nlanread:\n  source: ./a.md\n---\n## 主题\n\n- 条目一 [¶](lanread://L1)\n  续行内容\n\n段落条目开头\n第二行 [¶](lanread://L2)\n\n- 条目二 [¶](lanread://L3)\n";
        let parsed = parse_summary(content);
        assert_eq!(parsed.entries.len(), 3);
        // front matter(4 lines) + heading(5) + blank(6) → item at line 7, continuation ends line 8.
        assert_eq!(parsed.entries[0].start_line, 7);
        assert_eq!(parsed.entries[0].end_line, 8);
        // Paragraph entry: lines 10-11 (blank at 9, second para line at 11, blank 12).
        assert_eq!(parsed.entries[1].start_line, 10);
        assert_eq!(parsed.entries[1].end_line, 11);
        // Final item at line 13 (blank at 12).
        assert_eq!(parsed.entries[2].start_line, 13);
        assert_eq!(parsed.entries[2].end_line, 13);
    }
}
