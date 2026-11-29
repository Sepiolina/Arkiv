//! Rule chains for "Sort into folders" (organize mode `ByRules`).
//!
//! A chain is an ordered list of rules. For each file the **first enabled
//! rule whose conditions all match** decides its folder; files that match no
//! rule go to an optional catch-all folder or stay where they are.
//!
//! Conditions (all optional; an empty rule matches every file):
//! * `namePattern`: regular expression on the file name, case-insensitive
//!   (the `regex` crate: linear-time matching, so no pattern can hang the app)
//! * `extensions`: any of these (case-insensitive, leading dot optional)
//! * `kinds`: any of these file kinds
//! * `minSize` / `maxSize`: bytes, inclusive
//! * `modifiedAfter` / `modifiedBefore`: epoch milliseconds, inclusive / exclusive
//! * `tagIds`: the file has any of these tags
//!
//! The folder is a template relative to the destination, `/`-separated, with
//! placeholders `{year}`, `{month}`, `{day}`, `{ext}`, `{kind}`, `{size}`,
//! `{tag}` and `{category}`, e.g. `Photos/{year}/{month}`. Every resulting
//! path segment is made safe with [`folder_name_for`], so a template can never
//! climb out of the destination (`..` becomes `_`).

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::organize::{folder_name_for, get_kind_folder, size_folder, timestamp_to_ymd};
use crate::query::{FileRow, Kind};
use crate::tags::Tag;

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct OrganizeRule {
    /// Label shown in the rules editor.
    pub name: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    pub name_pattern: Option<String>,
    pub extensions: Vec<String>,
    pub kinds: Vec<Kind>,
    pub min_size: Option<u64>,
    pub max_size: Option<u64>,
    pub modified_after: Option<i64>,
    pub modified_before: Option<i64>,
    pub tag_ids: Vec<i64>,
    /// Folder template, e.g. `Photos/{year}/{month}`.
    pub folder: String,
}

/// A named, saved chain (kept in the app settings).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct RuleChain {
    pub name: String,
    pub rules: Vec<OrganizeRule>,
    /// Folder for files no rule matches; `None` leaves them in place.
    pub unmatched_folder: Option<String>,
}

const PLACEHOLDERS: &[&str] = &["year", "month", "day", "ext", "kind", "size", "tag", "category"];

#[derive(Debug, Clone)]
enum Piece {
    Text(String),
    Var(&'static str),
}

/// A rule ready to evaluate (pattern compiled, template parsed).
#[derive(Debug)]
pub struct CompiledRule {
    pub index: usize,
    regex: Option<Regex>,
    extensions: HashSet<String>,
    kinds: Vec<Kind>,
    min_size: Option<u64>,
    max_size: Option<u64>,
    after_ns: Option<i64>,
    before_ns: Option<i64>,
    tag_ids: Vec<i64>,
    /// Template segments, each a sequence of text and placeholders.
    segments: Vec<Vec<Piece>>,
}

fn label(i: usize, r: &OrganizeRule) -> String {
    if r.name.trim().is_empty() {
        format!("Rule {}", i + 1)
    } else {
        format!("Rule {} (\u{201c}{}\u{201d})", i + 1, r.name.trim())
    }
}

fn parse_template(t: &str) -> Result<Vec<Vec<Piece>>, String> {
    let mut segments = Vec::new();
    for seg in t.split(['/', '\\']) {
        let seg = seg.trim();
        if seg.is_empty() {
            continue;
        }
        let mut pieces = Vec::new();
        let mut rest = seg;
        while let Some(open) = rest.find('{') {
            if open > 0 {
                pieces.push(Piece::Text(rest[..open].to_string()));
            }
            let after = &rest[open + 1..];
            let close = after.find('}').ok_or_else(|| format!("unclosed '{{' in folder \u{201c}{}\u{201d}", t))?;
            let name = after[..close].trim().to_lowercase();
            let var = PLACEHOLDERS
                .iter()
                .find(|p| **p == name)
                .ok_or_else(|| format!("unknown placeholder {{{}}} (use {})", name, PLACEHOLDERS.iter().map(|p| format!("{{{p}}}")).collect::<Vec<_>>().join(", ")))?;
            pieces.push(Piece::Var(var));
            rest = &after[close + 1..];
        }
        if !rest.is_empty() {
            pieces.push(Piece::Text(rest.to_string()));
        }
        segments.push(pieces);
    }
    Ok(segments)
}

/// Check and prepare a chain. Errors name the rule and the problem.
pub fn compile_rules(rules: &[OrganizeRule]) -> Result<Vec<CompiledRule>, String> {
    let mut out = Vec::new();
    for (i, r) in rules.iter().enumerate() {
        if !r.enabled {
            continue;
        }
        let err = |m: String| format!("{}: {}", label(i, r), m);
        let regex = match r.name_pattern.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
            Some(p) => Some(
                RegexBuilder::new(p)
                    .case_insensitive(true)
                    .size_limit(1 << 20)
                    .build()
                    .map_err(|e| err(format!("invalid name pattern: {}", e)))?,
            ),
            None => None,
        };
        if let (Some(a), Some(b)) = (r.min_size, r.max_size) {
            if a > b {
                return Err(err("the minimum size is larger than the maximum".into()));
            }
        }
        if let (Some(a), Some(b)) = (r.modified_after, r.modified_before) {
            if a >= b {
                return Err(err("\u{201c}modified after\u{201d} must be before \u{201c}modified before\u{201d}".into()));
            }
        }
        out.push(CompiledRule {
            index: i,
            regex,
            extensions: r
                .extensions
                .iter()
                .map(|e| e.trim().trim_start_matches('.').to_lowercase())
                .filter(|e| !e.is_empty())
                .collect(),
            kinds: r.kinds.clone(),
            min_size: r.min_size,
            max_size: r.max_size,
            after_ns: r.modified_after.map(|ms| ms.saturating_mul(1_000_000)),
            before_ns: r.modified_before.map(|ms| ms.saturating_mul(1_000_000)),
            tag_ids: r.tag_ids.clone(),
            segments: parse_template(&r.folder).map_err(err)?,
        });
    }
    if out.is_empty() {
        return Err("Add at least one enabled rule".into());
    }
    Ok(out)
}

impl CompiledRule {
    pub fn matches(&self, f: &FileRow) -> bool {
        if let Some(re) = &self.regex {
            if !re.is_match(&f.name) {
                return false;
            }
        }
        if !self.extensions.is_empty() {
            let ext = f.ext.as_deref().unwrap_or("").to_lowercase();
            if !self.extensions.contains(&ext) {
                return false;
            }
        }
        if !self.kinds.is_empty() && !f.kind.map(|k| self.kinds.contains(&k)).unwrap_or(false) {
            return false;
        }
        if self.min_size.map(|m| f.size < m).unwrap_or(false) || self.max_size.map(|m| f.size > m).unwrap_or(false) {
            return false;
        }
        if self.after_ns.map(|a| f.mtime_ns < a).unwrap_or(false)
            || self.before_ns.map(|b| f.mtime_ns >= b).unwrap_or(false)
        {
            return false;
        }
        if !self.tag_ids.is_empty() && !self.tag_ids.iter().any(|t| f.tag_ids.contains(t)) {
            return false;
        }
        true
    }

    /// The folder (relative to the destination) for a file this rule matched.
    pub fn folder_for(&self, f: &FileRow, tags: &HashMap<i64, &Tag>) -> PathBuf {
        // {tag}: the first of the rule's tags the file has, else its first tag.
        let tag = if self.tag_ids.is_empty() {
            f.tag_ids.iter().find_map(|id| tags.get(id))
        } else {
            self.tag_ids.iter().filter(|id| f.tag_ids.contains(id)).find_map(|id| tags.get(id))
        };
        let (y, m, d) = timestamp_to_ymd(f.mtime_ns / 1_000_000_000);
        let value = |v: &str| -> String {
            match v {
                "year" => y.to_string(),
                "month" => format!("{:02}", m),
                "day" => format!("{:02}", d),
                "ext" => f
                    .ext
                    .as_deref()
                    .map(|e| e.trim().to_lowercase())
                    .filter(|e| !e.is_empty())
                    .unwrap_or_else(|| "no_ext".into()),
                "kind" => get_kind_folder(f.ext.as_deref(), f.kind).to_string(),
                "size" => size_folder(f.size).to_string(),
                "tag" => tag.map(|t| t.name.clone()).unwrap_or_else(|| "Untagged".into()),
                "category" => tag
                    .and_then(|t| t.category.clone())
                    .filter(|c| !c.trim().is_empty())
                    .unwrap_or_else(|| "Uncategorized".into()),
                _ => String::new(),
            }
        };
        let mut p = PathBuf::new();
        for seg in &self.segments {
            let s: String = seg
                .iter()
                .map(|piece| match piece {
                    Piece::Text(t) => t.clone(),
                    Piece::Var(v) => value(v),
                })
                .collect();
            p.push(folder_name_for(&s));
        }
        p
    }
}

/// The first rule in the chain that matches `f`.
pub fn first_match<'a>(rules: &'a [CompiledRule], f: &FileRow) -> Option<&'a CompiledRule> {
    rules.iter().find(|r| r.matches(f))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(name: &str, size: u64, mtime_s: i64, tags: Vec<i64>) -> FileRow {
        let ext = name.rsplit_once('.').map(|(_, e)| e.to_string());
        FileRow {
            id: 1,
            name: name.into(),
            kind: ext.as_deref().map(crate::query::determine_kind),
            ext,
            size,
            mtime_ns: mtime_s * 1_000_000_000,
            tag_ids: tags,
            ..Default::default()
        }
    }

    fn rule(folder: &str) -> OrganizeRule {
        OrganizeRule { enabled: true, folder: folder.into(), ..Default::default() }
    }

    #[test]
    fn first_matching_rule_wins_and_conditions_combine() {
        let rules = vec![
            OrganizeRule { name: "Screens".into(), name_pattern: Some(r"^screenshot".into()), ..rule("Screenshots") },
            OrganizeRule { kinds: vec![Kind::Image], min_size: Some(1000), ..rule("Photos/{year}/{month}") },
            OrganizeRule { extensions: vec![".PDF".into(), "docx".into()], ..rule("Docs/{ext}") },
        ];
        let c = compile_rules(&rules).unwrap();
        let tags = HashMap::new();
        // 2024-03-05 12:00 UTC
        let t = 1_709_640_000;
        let pick = |f: &FileRow| first_match(&c, f).map(|r| (r.index, r.folder_for(f, &tags)));

        assert_eq!(pick(&file("Screenshot 1.png", 5000, t, vec![])), Some((0, PathBuf::from("Screenshots"))));
        assert_eq!(pick(&file("beach.JPG", 5000, t, vec![])), Some((1, PathBuf::from("Photos/2024/03"))));
        assert_eq!(pick(&file("tiny.jpg", 10, t, vec![])), None, "too small for the photo rule");
        assert_eq!(pick(&file("cv.Pdf", 10, t, vec![])), Some((2, PathBuf::from("Docs/pdf"))));
        assert_eq!(pick(&file("notes.txt", 10, t, vec![])), None);
    }

    #[test]
    fn dates_tags_and_disabled_rules() {
        let work = Tag { id: 7, name: "Work".into(), category: Some("Life".into()), color: None, count: None };
        let tags: HashMap<i64, &Tag> = [(7, &work)].into_iter().collect();
        let jan_2025_ms = 1_735_689_600_000; // 2025-01-01
        let rules = vec![
            OrganizeRule { enabled: false, ..rule("Never") },
            OrganizeRule { tag_ids: vec![7], ..rule("{category}/{tag}/{year}") },
            OrganizeRule { modified_before: Some(jan_2025_ms), ..rule("Old") },
            rule("Rest/{kind}"),
        ];
        let c = compile_rules(&rules).unwrap();
        let t2024 = 1_709_640_000;
        let t2025 = 1_740_000_000;
        let f = |n: &str, t: i64, tags: Vec<i64>| file(n, 1, t, tags);
        let pick = |x: FileRow| first_match(&c, &x).unwrap().folder_for(&x, &tags);
        assert_eq!(pick(f("a.txt", t2025, vec![7])), PathBuf::from("Life/Work/2025"));
        assert_eq!(pick(f("a.txt", t2024, vec![])), PathBuf::from("Old"));
        assert_eq!(pick(f("a.mp3", t2025, vec![])), PathBuf::from("Rest/Audio"));
    }

    #[test]
    fn templates_cannot_escape_the_destination() {
        let c = compile_rules(&[rule("../../etc/{ext}"), rule("/abs/x")]).unwrap();
        let x = file("a.txt", 1, 0, vec![]);
        let p = c[0].folder_for(&x, &HashMap::new());
        assert!(p.components().all(|c| matches!(c, std::path::Component::Normal(_))), "{p:?}");
        assert_eq!(p, PathBuf::from("_/_/etc/txt"));
        assert_eq!(c[1].folder_for(&x, &HashMap::new()), PathBuf::from("abs/x"));
    }

    #[test]
    fn mistakes_are_reported_with_the_rule() {
        let bad = |r: OrganizeRule| compile_rules(&[rule("ok"), r]).unwrap_err();
        assert!(bad(OrganizeRule { name: "X".into(), name_pattern: Some("(".into()), ..rule("a") }).starts_with("Rule 2 (\u{201c}X\u{201d}): invalid name pattern"));
        assert!(bad(rule("{nope}")).contains("unknown placeholder {nope}"));
        assert!(bad(rule("{year")).contains("unclosed"));
        assert!(bad(OrganizeRule { min_size: Some(5), max_size: Some(1), ..rule("a") }).contains("minimum size"));
        assert_eq!(compile_rules(&[]).unwrap_err(), "Add at least one enabled rule");
        assert!(compile_rules(&[OrganizeRule { enabled: false, ..rule("a") }]).is_err());
    }
}
