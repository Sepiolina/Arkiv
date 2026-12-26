//! What the search box understands, and how well a file fits it.
//!
//! * Words in any order, in the name or the folders: `beach 2024` finds
//!   `2024/Summer/beach_01.jpg`.
//! * Capitals and accents don't matter: `cafe` finds `Café`.
//! * `"two words"` stay together, `-word` leaves files out, `*.pdf` and `img_??`
//!   are patterns for the whole name.
//! * If nothing fits, words with a typing mistake in them are accepted.
//!
//! `src/find.ts` does the same for the browser preview and for marking what matched.

use std::borrow::Cow;
use unicode_normalization::UnicodeNormalization;

/// Lowercase, without accents. Two spellings a person would call the same come
/// out the same (also `é` in one piece and in two, as Macs store it).
pub fn fold(s: &str) -> Cow<'_, str> {
    if s.is_ascii() {
        return if s.bytes().any(|b| b.is_ascii_uppercase()) { Cow::Owned(s.to_ascii_lowercase()) } else { Cow::Borrowed(s) };
    }
    let mut out = String::with_capacity(s.len());
    for c in s.nfkd().filter(|c| !('\u{300}'..='\u{36f}').contains(c)).flat_map(char::to_lowercase) {
        match c {
            'ß' => out.push_str("ss"),
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            'ø' => out.push('o'),
            'ł' => out.push('l'),
            'đ' => out.push('d'),
            'ı' => out.push('i'),
            // left over from lowercasing "İ"
            '\u{307}' => {}
            c => out.push(c),
        }
    }
    Cow::Owned(out)
}

#[derive(Debug, Clone, PartialEq)]
enum Term {
    Text(String),
    /// With `*` or `?`: has to fit the whole name.
    Pattern(Vec<char>),
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Query {
    want: Vec<Term>,
    without: Vec<Term>,
    /// Everything typed, for "this is exactly the name".
    whole: String,
}

impl Query {
    pub fn parse(text: &str) -> Self {
        let text = fold(text.trim()).replace('\\', "/");
        let mut q = Query { whole: text.split_whitespace().collect::<Vec<_>>().join(" "), ..Default::default() };
        let is_quote = |c: char| matches!(c, '"' | '“' | '”' | '„');
        let mut rest = text.trim_start();
        while !rest.is_empty() {
            let out = rest.starts_with('-') && rest[1..].starts_with(|c: char| !c.is_whitespace());
            if out {
                rest = &rest[1..];
            }
            let (word, quoted, tail) = if rest.starts_with(is_quote) {
                let inner = &rest[rest.chars().next().map_or(0, char::len_utf8)..];
                match inner.char_indices().find(|(_, c)| is_quote(*c)) {
                    Some((i, c)) => (&inner[..i], true, &inner[i + c.len_utf8()..]),
                    // Still being typed.
                    None => (inner, true, ""),
                }
            } else {
                let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
                (&rest[..end], false, &rest[end..])
            };
            rest = tail.trim_start();
            let word = word.trim();
            // A lone "-" between words means nothing.
            if word.is_empty() || (!quoted && word == "-") {
                continue;
            }
            // "what's up?" is a question, not a pattern.
            let word = match word.strip_suffix('?') {
                Some(w) if !quoted && !w.is_empty() && !w.contains(['*', '?']) => w,
                _ => word,
            };
            let term = if !quoted && word.contains(['*', '?']) {
                Term::Pattern(word.chars().collect())
            } else {
                Term::Text(word.to_string())
            };
            if out { q.without.push(term) } else { q.want.push(term) }
        }
        q
    }

    pub fn is_empty(&self) -> bool {
        self.want.is_empty() && self.without.is_empty()
    }

    pub fn matches(&self, name: &str, rel: &str) -> bool {
        // The name is normally the end of the path, so one look covers both.
        let whole_path = rel.ends_with(name);
        let has = |t: &Term| match t {
            Term::Text(t) => contains(rel, t) || (!whole_path && contains(name, t)),
            Term::Pattern(p) => fits_pattern(name, p),
        };
        self.want.iter().all(has) && !self.without.iter().any(has)
    }

    /// How well a matching file fits; smaller is better.
    pub fn rank(&self, name: &str) -> i64 {
        let name = fold(name);
        let stem = name.rfind('.').filter(|i| *i > 0).map_or(&name[..], |i| &name[..i]);
        if !self.whole.is_empty() && (name == self.whole || stem == self.whole) {
            return 0;
        }
        let (mut inside, mut at_start, mut at_word) = (0, false, 0);
        for t in &self.want {
            match t {
                Term::Pattern(_) => {
                    inside += 1;
                    at_word += 1;
                }
                Term::Text(t) => {
                    let Some(first) = name.find(t.as_str()) else { continue };
                    inside += 1;
                    at_start |= first == 0;
                    at_word += i64::from(starts_a_word(&name, t));
                }
            }
        }
        let all = self.want.len() as i64;
        match () {
            _ if inside == all && at_word == all && at_start => 1,
            _ if inside == all && at_word == all => 2,
            _ if inside == all => 3,
            _ if inside > 0 => 4,
            _ => 5,
        }
    }

    /// Typing mistakes to accept, or None when the file doesn't fit even then.
    /// Smaller is better; a hit in the name beats one in the folders.
    pub fn near(&self, name: &str, rel: &str) -> Option<i64> {
        let folded = fold(rel);
        let name = fold(name);
        let mut worst = 0;
        for t in &self.want {
            worst += match t {
                Term::Pattern(p) => {
                    if !fits_pattern(&name, p) {
                        return None;
                    }
                    0
                }
                Term::Text(t) if name.contains(t.as_str()) => 0,
                Term::Text(t) if folded.contains(t.as_str()) => 1,
                Term::Text(t) => {
                    let allowed = mistakes_allowed(t);
                    if allowed == 0 {
                        return None;
                    }
                    match mistakes(&name, t, allowed) {
                        Some(n) => 2 * n as i64,
                        None => 2 * mistakes(&folded, t, allowed)? as i64 + 1,
                    }
                }
            };
        }
        let left_out = |t: &Term| match t {
            Term::Text(t) => folded.contains(t.as_str()) || name.contains(t.as_str()),
            Term::Pattern(p) => fits_pattern(&name, p),
        };
        (!self.without.iter().any(left_out)).then_some(worst)
    }

    /// Whether a second, more forgiving look makes sense.
    pub fn can_be_near(&self) -> bool {
        self.want.iter().any(|t| matches!(t, Term::Text(t) if mistakes_allowed(t) > 0))
    }
}

/// `needle` is folded already.
fn contains(hay: &str, needle: &str) -> bool {
    if hay.is_ascii() {
        return needle.is_ascii() && crate::persist::contains_ci(hay, needle);
    }
    fold(hay).contains(needle)
}

/// `a` at the start, or after something that is not a letter or digit, or a
/// number after letters (`img2024`).
fn starts_a_word(hay: &str, needle: &str) -> bool {
    let first = needle.chars().next();
    let is_digit = first.is_some_and(|c| c.is_numeric());
    // "(1)" or ".pdf" bring their own start
    let own = first.is_some_and(|c| !c.is_alphanumeric());
    hay.match_indices(needle).any(|(i, _)| {
        own || match hay[..i].chars().next_back() {
            None => true,
            Some(before) => !before.is_alphanumeric() || (is_digit != before.is_numeric()),
        }
    })
}

/// `*` is anything, `?` is one character.
fn fits_pattern(name: &str, pattern: &[char]) -> bool {
    let name: Vec<char> = fold(name).chars().collect();
    let (mut n, mut p) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while n < name.len() {
        if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, n));
            p += 1;
        } else if p < pattern.len() && (pattern[p] == '?' || pattern[p] == name[n]) {
            p += 1;
            n += 1;
        } else if let Some((sp, sn)) = star {
            p = sp + 1;
            n = sn + 1;
            star = Some((sp, sn + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

fn mistakes_allowed(word: &str) -> usize {
    match word.chars().count() {
        0..=3 => 0,
        // Longer is a pasted sentence, not a typing mistake.
        33.. => 0,
        // "2023" is not a mistyped "2024".
        _ if word.chars().any(|c| c.is_numeric()) => 0,
        4..=7 => 1,
        _ => 2,
    }
}

/// Which of a to z occur.
fn letters(s: &str) -> u32 {
    s.bytes().filter(u8::is_ascii_lowercase).fold(0, |m, b| m | 1 << (b - b'a'))
}

/// The fewest typing mistakes (missing, extra, wrong or swapped letters) that
/// make `word` appear somewhere in `hay`, if at most `allowed`.
fn mistakes(hay: &str, word: &str, allowed: usize) -> Option<usize> {
    // Every letter that `hay` doesn't have at all is a mistake; most files end here.
    if (letters(word) & !letters(hay)).count_ones() as usize > allowed {
        return None;
    }
    let word: Vec<char> = word.chars().collect();
    let n = word.len();
    if n > 32 {
        return None;
    }
    // One row per letter of `hay`; a match may start anywhere, so row[0] is 0.
    let (mut before, mut last, mut row) = ([0u8; 33], [0u8; 33], [0u8; 33]);
    for (i, v) in last.iter_mut().enumerate().take(n + 1) {
        *v = i as u8;
    }
    let mut best = n as u8;
    let mut prev = '\0';
    for c in hay.chars() {
        row[0] = 0;
        for i in 1..=n {
            let mut v = (last[i - 1] + u8::from(word[i - 1] != c)).min(last[i] + 1).min(row[i - 1] + 1);
            if i > 1 && word[i - 1] == prev && word[i - 2] == c {
                v = v.min(before[i - 2] + 1);
            }
            row[i] = v;
        }
        best = best.min(row[n]);
        before = last;
        last = row;
        prev = c;
    }
    (best as usize <= allowed).then_some(best as usize)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(q: &str, rel: &str) -> bool {
        Query::parse(q).matches(rel.rsplit('/').next().unwrap(), rel)
    }

    #[test]
    fn words_match_in_any_order_in_name_and_folders() {
        assert!(hit("beach 2024", "2024/Summer/beach_01.jpg"));
        assert!(hit("2024 beach", "2024/Summer/beach_01.jpg"));
        assert!(!hit("beach 2023", "2024/Summer/beach_01.jpg"));
        assert!(hit("summer/beach", "2024/Summer/beach_01.jpg"));
        assert!(hit(r"summer\beach", "2024/Summer/beach_01.jpg"));
        assert!(hit("  ", "anything"));
    }

    #[test]
    fn capitals_and_accents_do_not_matter() {
        for (q, name) in [
            ("cafe", "Café.txt"),
            ("CAFÉ", "cafe.txt"),
            ("café", "cafe\u{301}.txt"),
            ("strasse", "Straße.txt"),
            ("smorrebrod", "Smørrebrød.txt"),
            ("łódź", "Lodz.txt"),
            ("istanbul", "İstanbul.txt"),
            ("日本", "旅行 日本.txt"),
        ] {
            assert!(hit(q, name), "{q} should find {name}");
        }
    }

    #[test]
    fn quotes_minus_and_patterns() {
        assert!(hit("\"new york\"", "Trips/New York 1.jpg"));
        assert!(!hit("\"york new\"", "Trips/New York 1.jpg"));
        assert!(hit("“new york”", "Trips/New York 1.jpg"));
        assert!(hit("\"new yo", "Trips/New York 1.jpg"), "still typing");
        assert!(!hit("trip -york", "Trips/New York 1.jpg"));
        assert!(hit("trip -paris", "Trips/New York 1.jpg"));
        assert!(!hit("-\"new york\"", "Trips/New York 1.jpg"));
        assert!(hit("new - york", "Trips/New York 1.jpg"), "a lone dash means nothing");
        assert!(hit("wi-fi", "wi-fi password.txt"));
        assert!(hit("*.PDF", "a/b.pdf") && !hit("*.pdf", "a/b.pdf.txt"));
        assert!(hit("img_??.jpg", "IMG_01.jpg") && !hit("img_??.jpg", "IMG_001.jpg"));
        assert!(hit("*a*b*", "xaxxbx") && !hit("*a*b", "xaxxbx"));
        assert!(hit("what's up?", "What's up 1.txt"));
        for odd in ["\"", "-", "--", "\"\"", "-\"", "*", "?", "”", "- -"] {
            Query::parse(odd).matches("a", "a");
        }
    }

    #[test]
    fn the_best_match_comes_first() {
        let rank = |q: &str, name: &str| Query::parse(q).rank(name);
        let order = ["notes.txt", "notes 2024.txt", "my notes.txt", "footnotes.txt", "other.txt"];
        let ranks: Vec<i64> = order.iter().map(|n| rank("notes", n)).collect();
        assert_eq!(ranks, [0, 1, 2, 3, 5]);
        assert_eq!(rank("trip notes", "notes.txt"), 4);
        assert_eq!(rank("2024", "img2024.jpg"), 2);
        assert_eq!(rank("notes.txt", "Notes.txt"), 0);
    }

    #[test]
    fn typing_mistakes_are_forgiven() {
        let near = |q: &str, rel: &str| Query::parse(q).near(rel.rsplit('/').next().unwrap(), rel);
        for q in ["holliday", "holday", "hoilday", "holidau", "holyday"] {
            assert!(near(q, "Pictures/Holiday 1.jpg").is_some(), "{q}");
        }
        assert_eq!(near("invoice", "Pictures/Holiday 1.jpg"), None);
        assert_eq!(near("2023", "2024/a.txt"), None, "numbers have to be right");
        assert_eq!(near("cat", "cut.txt"), None, "too short to guess");
        assert_eq!(near("holliday -pictures", "Pictures/Holiday 1.jpg"), None);
        assert!(near("holliday", "Holiday.jpg") < near("holliday", "Holiday/a.jpg"));
        assert!(!Query::parse("cat 2024").can_be_near() && Query::parse("photo").can_be_near());
        assert_eq!(near(&"x".repeat(200), "a"), None);
    }
}
