//! Text normalization, block fingerprints, and the 4-level fallback matcher
//! (design §3.3, §4.2, §4.3).

use std::collections::HashMap;

use crate::models::{BlockInfo, Item, Source, SourceStatus};

/// FNV-1a 64-bit hash.
pub fn fnv1a64(data: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in data {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0001_0000_0001_b3);
    }
    hash
}

/// Fingerprint string, e.g. "fnv1a64:a1b2c3d4e5f60708".
pub fn make_hash(normalized: &str) -> String {
    format!("fnv1a64:{:016x}", fnv1a64(normalized.as_bytes()))
}

/// First 24 characters (not bytes) of the normalized text (design §3.3).
pub fn make_excerpt(normalized: &str) -> String {
    normalized.chars().take(24).collect()
}

/// Does this raw line start with a manual-note prefix (`> !` / `> ?` / `> *`,
/// with or without the space)? Plain `>` quotes are NOT notes (design §3.3).
/// `> **bold**` is a bold quote, not an insight note.
pub fn note_prefix_kind(trimmed_line: &str) -> Option<crate::models::NoteType> {
    let t = trimmed_line.trim_start();
    let rest = t.strip_prefix('>')?;
    let rest = rest.trim_start();
    let mut chars = rest.chars();
    let first = chars.next()?;
    let kind = match first {
        '!' => crate::models::NoteType::Doubt,
        '?' => crate::models::NoteType::Question,
        '*' => {
            if chars.next() == Some('*') {
                return None;
            }
            crate::models::NoteType::Insight
        }
        _ => return None,
    };
    Some(kind)
}

fn fold_punct(c: char) -> char {
    match c {
        '，' | '、' => ',',
        '。' => '.',
        '！' => '!',
        '？' => '?',
        '：' => ':',
        '；' => ';',
        '（' => '(',
        '）' => ')',
        '“' | '”' | '„' | '«' | '»' => '"',
        '‘' | '’' => '\'',
        '【' | '〔' => '[',
        '】' | '〕' => ']',
        '《' => '<',
        '》' => '>',
        '～' | '〜' => '~',
        '—' | '－' => '-',
        '…' => '.',
        _ => c,
    }
}

fn is_fold_punct(c: char) -> bool {
    matches!(
        c,
        ',' | '.' | '!' | '?' | ':' | ';' | '(' | ')' | '[' | ']' | '"' | '\'' | '<' | '>' | '~' | '-'
    )
}

/// Normalize a chunk of source text (design §3.3):
/// 1. drop manual-note lines (`> !` / `> ?` / `> *`),
/// 2. trim and collapse all whitespace runs into single spaces,
/// 3. fold common full-width punctuation to half-width,
/// 4. drop spaces adjacent to punctuation so "定义，依赖" and "定义, 依赖"
///    fingerprint identically.
pub fn normalize(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for line in raw.lines() {
        let trimmed = line.trim();
        if note_prefix_kind(trimmed).is_some() {
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        let mut last_was_space = false;
        let mut last_was_punct = false;
        for ch in trimmed.chars() {
            if ch.is_whitespace() {
                if !last_was_space && !last_was_punct {
                    out.push(' ');
                }
                last_was_space = true;
                continue;
            }
            let folded = fold_punct(ch);
            last_was_space = false;
            last_was_punct = is_fold_punct(folded);
            out.push(folded);
        }
    }
    out
}

/// Normalized Levenshtein similarity in [0, 1].
pub fn similarity(a: &str, b: &str) -> f64 {
    let (ac, bc) = (a.chars().count(), b.chars().count());
    if ac == 0 && bc == 0 {
        return 1.0;
    }
    let max = ac.max(bc);
    if max == 0 {
        return 1.0;
    }
    let dist = strsim::levenshtein(a, b);
    1.0 - (dist as f64 / max as f64)
}

pub const DRIFT_SIMILARITY_THRESHOLD: f64 = 0.6;

/// Pick the best block overlapping a 1-based inclusive line range:
/// max overlap first, then innermost (smallest span), then later start.
pub fn block_for_lines<'a>(
    blocks: &'a [BlockInfo],
    start_line: usize,
    end_line: usize,
) -> Option<&'a BlockInfo> {
    let mut best: Option<&BlockInfo> = None;
    let mut best_overlap = 0usize;
    for b in blocks {
        let lo = b.start_line.max(start_line);
        let hi = b.end_line.min(end_line);
        if hi < lo {
            continue;
        }
        let overlap = hi - lo + 1;
        let better = match best {
            None => true,
            Some(cur) => {
                if overlap != best_overlap {
                    overlap > best_overlap
                } else {
                    let cur_span = cur.end_line - cur.start_line + 1;
                    let new_span = b.end_line - b.start_line + 1;
                    if new_span != cur_span {
                        new_span < cur_span
                    } else {
                        b.start_line > cur.start_line
                    }
                }
            }
        };
        if better {
            best = Some(b);
            best_overlap = overlap;
        }
    }
    best
}

/// Resolve which doc a source belongs to: explicit key, or the primary doc
/// for legacy sources with an empty key.
pub fn doc_key_of<'a>(src_doc: &'a str, primary_key: &'a str) -> &'a str {
    if src_doc.is_empty() {
        primary_key
    } else {
        src_doc
    }
}

/// Re-run the 4-level fallback over every item source against the current
/// blocks of each source document. `docs` = (key, blocks) pairs, primary
/// first. Mutates sources in place (shifted updates block_id and persists).
/// Returns true when anything changed.
pub fn rematch(docs: &[(String, &[BlockInfo])], items: &mut [Item]) -> bool {
    let primary_key = docs.first().map(|(k, _)| k.as_str()).unwrap_or("");
    // Identity/hash lookups are per-document: block ids and fingerprints may
    // repeat across documents, but a source never jumps between docs.
    let mut by_id: HashMap<(&str, &str), &BlockInfo> = HashMap::new();
    let mut by_hash: HashMap<(&str, &str), &BlockInfo> = HashMap::new();
    for (key, blocks) in docs {
        for b in *blocks {
            by_id.insert((key.as_str(), b.id.as_str()), b);
            by_hash
                .entry((key.as_str(), b.norm_hash.as_str()))
                .or_insert(b);
        }
    }

    let mut changed = false;
    for item in items.iter_mut() {
        for src in &mut item.sources {
            let key = doc_key_of(&src.doc, primary_key);
            let (new_status, new_block_id, new_norm_text) = match by_id.get(&(key, src.block_id.as_str())) {
                // Level 1 / 3: the anchored block id still exists in this doc.
                Some(b) => {
                    if b.norm_hash == src.norm_hash {
                        (SourceStatus::Matched, src.block_id.clone(), src.norm_text.clone())
                    } else if similarity(&src.norm_text, &b.norm_text) >= DRIFT_SIMILARITY_THRESHOLD {
                        // Level 3: drifted — track the evolved text so gradual
                        // edits keep comparing against the latest revision.
                        (SourceStatus::Drifted, src.block_id.clone(), b.norm_text.clone())
                    } else {
                        (SourceStatus::Stale, src.block_id.clone(), src.norm_text.clone())
                    }
                }
                None => match by_hash.get(&(key, src.norm_hash.as_str())) {
                    // Level 2: hash survives elsewhere in the same doc → moved.
                    Some(b) => (SourceStatus::Shifted, b.id.clone(), b.norm_text.clone()),
                    // Level 4.
                    None => (SourceStatus::Stale, src.block_id.clone(), src.norm_text.clone()),
                },
            };

            if src.status != new_status || src.block_id != new_block_id || src.norm_text != new_norm_text {
                src.status = new_status;
                src.block_id = new_block_id;
                src.norm_text = new_norm_text;
                changed = true;
            }
        }
    }
    changed
}

/// Initial resolution of a fresh anchor: returns a Source bound to the block,
/// or an unresolved (stale) Source if nothing overlaps the line range.
pub fn source_from_anchor(
    blocks: &[BlockInfo],
    doc: &str,
    start_line: usize,
    end_line: usize,
    anchor_lines: &str,
) -> Source {
    match block_for_lines(blocks, start_line, end_line) {
        Some(b) => Source {
            doc: doc.to_string(),
            block_id: b.id.clone(),
            norm_hash: b.norm_hash.clone(),
            excerpt: b.excerpt.clone(),
            anchor_lines: anchor_lines.to_string(),
            status: SourceStatus::Matched,
            norm_text: b.norm_text.clone(),
        },
        None => Source {
            doc: doc.to_string(),
            block_id: String::new(),
            norm_hash: String::new(),
            excerpt: String::new(),
            anchor_lines: anchor_lines.to_string(),
            status: SourceStatus::Stale,
            norm_text: String::new(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Priority;

    fn docs_tup(blocks: &[BlockInfo]) -> Vec<(String, &[BlockInfo])> {
        vec![("main".to_string(), blocks)]
    }

    fn block(id: &str, start: usize, end: usize, text: &str) -> BlockInfo {
        let norm = normalize(text);
        BlockInfo {
            id: id.to_string(),
            kind: "paragraph",
            start_line: start,
            end_line: end,
            start_byte: 0,
            end_byte: 0,
            excerpt: make_excerpt(&norm),
            norm_hash: make_hash(&norm),
            norm_text: norm,
        }
    }

    #[test]
    fn normalization_collapses_whitespace_and_fullwidth() {
        let a = normalize("偏序集的定义，依赖  三条公理。");
        let b = normalize("偏序集的定义,  依赖 三条公理.");
        assert_eq!(a, b);
        assert_eq!(normalize("  a\n\n b\t c  "), "a b c");
    }

    #[test]
    fn normalization_drops_note_lines() {
        let a = normalize("正文一\n> ! 质疑这一句\n正文二");
        let b = normalize("正文一 正文二");
        assert_eq!(a, b);
        // Plain quotes are kept (punctuation folds, space after '>' collapses).
        assert_eq!(normalize("> 普通引用"), ">普通引用");
    }

    #[test]
    fn fnv1a64_known_vector() {
        // FNV-1a 64 of "a"
        assert_eq!(fnv1a64(b"a"), 0xaf63dc4c8601ec8c);
    }

    #[test]
    fn excerpt_takes_chars_not_bytes() {
        let text = "这是一个超过二十四个字符的中文句子用于验证摘要截取逻辑是否按字符计算";
        assert_eq!(make_excerpt(text).chars().count(), 24);
        assert!(make_excerpt(text).len() > 24); // 3 bytes each
    }

    #[test]
    fn similarity_perfect_and_zero() {
        assert!((similarity("abcdef", "abcdef") - 1.0).abs() < 1e-9);
        assert!(similarity("abcdef", "uvwxyz") < 0.3);
        assert!(similarity("完全不同的两段中文文本内容", "abc") < 0.6);
    }

    #[test]
    fn level1_matched_and_level3_drifted() {
        let blocks = vec![
            block("b_1", 1, 1, "原始段落内容保持不变"),
            block("b_2", 2, 2, "另一段完全独立的内容"),
        ];
        let make_items = || {
            vec![Item {
                id: "s1".into(),
                item_key: "k1".into(),
                topic_id: "t1".into(),
                priority: Priority::Suggested,
                summary: "x".into(),
                sources: vec![Source {
                    doc: String::new(),
                    block_id: "b_1".into(),
                    norm_hash: blocks[0].norm_hash.clone(),
                    excerpt: String::new(),
                    anchor_lines: "L1".into(),
                    status: SourceStatus::Matched,
                    norm_text: blocks[0].norm_text.clone(),
                }],
                pinned: false,
                manual_override: false,
            }]
        };
        // Doc unchanged: nothing to update.
        let mut items = make_items();
        assert!(!rematch(&docs_tup(&blocks), &mut items));
        // Doc changed: b_1 text drifts slightly (similarity stays high).
        let new_blocks = vec![
            block("b_1", 1, 1, "原始段落内容保持不变的说法"),
            block("b_2", 2, 2, "另一段完全独立的内容"),
        ];
        let mut items = make_items();
        assert!(rematch(&docs_tup(&new_blocks), &mut items));
        assert_eq!(items[0].sources[0].status, SourceStatus::Drifted);
        // Stable after the drift is recorded.
        assert!(!rematch(&docs_tup(&new_blocks), &mut items));
    }

    #[test]
    fn moved_block_is_shifted_and_auto_heals_to_matched() {
        let text = "这一段整体被移动到了文档的其他位置";
        let blocks = vec![block("b_1", 1, 1, text)];
        let mut items = vec![Item {
            id: "s1".into(),
            item_key: "k".into(),
            topic_id: "t1".into(),
            priority: Priority::Suggested,
            summary: "x".into(),
            sources: vec![Source {
                doc: String::new(),
                block_id: "b_1".into(),
                norm_hash: blocks[0].norm_hash.clone(),
                excerpt: String::new(),
                anchor_lines: "L1".into(),
                status: SourceStatus::Matched,
                norm_text: blocks[0].norm_text.clone(),
            }],
            pinned: false,
            manual_override: false,
        }];
        // Same text now lives at b_5 (id disappeared).
        let new_blocks = vec![block("b_3", 1, 1, "别的内容"), block("b_5", 5, 5, text)];
        assert!(rematch(&docs_tup(&new_blocks), &mut items));
        assert_eq!(items[0].sources[0].status, SourceStatus::Shifted);
        assert_eq!(items[0].sources[0].block_id, "b_5");
        // Next evaluation with the fixed id: rule 1 applies → matched.
        assert!(rematch(&docs_tup(&new_blocks), &mut items));
        assert_eq!(items[0].sources[0].status, SourceStatus::Matched);
        // No further change.
        assert!(!rematch(&docs_tup(&new_blocks), &mut items));
    }

    #[test]
    fn big_edit_is_stale_even_if_id_survives() {
        let old = "旧的段落主题完全不同";
        let blocks = vec![block("b_1", 1, 1, old)];
        let mut items = vec![Item {
            id: "s1".into(),
            item_key: "k".into(),
            topic_id: "t1".into(),
            priority: Priority::Suggested,
            summary: "x".into(),
            sources: vec![Source {
                doc: String::new(),
                block_id: "b_1".into(),
                norm_hash: blocks[0].norm_hash.clone(),
                excerpt: String::new(),
                anchor_lines: "L1".into(),
                status: SourceStatus::Matched,
                norm_text: blocks[0].norm_text.clone(),
            }],
            pinned: false,
            manual_override: false,
        }];
        let new_blocks = vec![block("b_1", 1, 1, "重写后的全新内容毫无相似之处")];
        assert!(rematch(&docs_tup(&new_blocks), &mut items));
        assert_eq!(items[0].sources[0].status, SourceStatus::Stale);
    }

    #[test]
    fn block_for_lines_prefers_overlap_then_innermost() {
        let blocks = vec![
            block("b_1", 1, 10, "outer span"),
            block("b_2", 3, 5, "inner span"),
        ];
        // Exact inner hit.
        assert_eq!(block_for_lines(&blocks, 4, 4).unwrap().id, "b_2");
        // Equal overlap → innermost wins.
        assert_eq!(block_for_lines(&blocks, 3, 5).unwrap().id, "b_2");
        // Anchor covers the whole outer span → more overlap wins.
        assert_eq!(block_for_lines(&blocks, 1, 10).unwrap().id, "b_1");
        // Outside everything.
        assert!(block_for_lines(&blocks, 20, 22).is_none());
    }
}
