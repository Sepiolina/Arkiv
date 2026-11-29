use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use crate::store::{with_store, with_store_mut};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: i64,
    pub name: String,
    pub category: Option<String>,
    pub color: Option<String>,
    pub count: Option<i64>,
}

fn clean_opt(v: Option<String>) -> Option<String> {
    v.and_then(|c| {
        let t = c.trim().to_string();
        if t.is_empty() { None } else { Some(t) }
    })
}

fn clean_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty() {
        return Err("Tag name cannot be empty".into());
    }
    if n.chars().count() > 100 {
        return Err("Tag name is too long (max 100 characters)".into());
    }
    Ok(n.to_string())
}

/// All tags with live usage counts.
pub fn list_all_tags() -> Vec<Tag> {
    with_store(|s| {
        // One indexed GROUP BY instead of visiting every file.
        let counts: HashMap<i64, i64> = s
            .files
            .conn()
            .prepare_cached("SELECT tag_id, count(*) FROM file_tags GROUP BY tag_id")
            .and_then(|mut st| {
                st.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
                    .collect::<rusqlite::Result<HashMap<_, _>>>()
            })
            .unwrap_or_default();
        let mut tags: Vec<Tag> = s
            .tags
            .iter()
            .cloned()
            .map(|mut t| {
                t.count = Some(*counts.get(&t.id).unwrap_or(&0));
                t
            })
            .collect();
        tags.sort_by(|a, b| {
            a.category
                .clone()
                .unwrap_or_default()
                .to_lowercase()
                .cmp(&b.category.clone().unwrap_or_default().to_lowercase())
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });
        tags
    })
}

/// Creates a tag. Creating a tag that already exists (same name and category,
/// case-insensitive) returns the existing one instead of a duplicate.
pub fn create_new_tag(
    name: String,
    category: Option<String>,
    color: Option<String>,
) -> Result<Tag, String> {
    let name = clean_name(&name)?;
    let category = clean_opt(category);
    let color = clean_opt(color);
    Ok(with_store_mut(|s| {
        if let Some(existing) = s.tags.iter().find(|t| {
            t.name.to_lowercase() == name.to_lowercase()
                && t.category.clone().unwrap_or_default().to_lowercase()
                    == category.clone().unwrap_or_default().to_lowercase()
        }) {
            return existing.clone();
        }
        let tag = Tag { id: s.alloc_tag_id(), name, category, color, count: Some(0) };
        s.tags.push(tag.clone());
        tag
    }))
}

pub fn update_existing_tag(
    id: i64,
    name: String,
    category: Option<String>,
    color: Option<String>,
) -> Result<Tag, String> {
    let name = clean_name(&name)?;
    let category = clean_opt(category);
    let color = clean_opt(color);
    with_store_mut(|s| {
        let count = tag_usage(s, id);
        let tag = s
            .tags
            .iter_mut()
            .find(|t| t.id == id)
            .ok_or_else(|| format!("Tag #{} not found", id))?;
        tag.name = name;
        tag.category = category;
        tag.color = color;
        tag.count = Some(count);
        Ok(tag.clone())
    })
}

/// Deletes a tag and removes it from every file.
pub fn delete_existing_tag(id: i64) {
    with_store_mut(|s| {
        s.tags.retain(|t| t.id != id);
        s.files.execute("DELETE FROM file_tags WHERE tag_id = ?1", &[&id]);
    });
}

fn tag_usage(s: &crate::store::Store, tag_id: i64) -> i64 {
    s.files
        .conn()
        .prepare_cached("SELECT count(*) FROM file_tags WHERE tag_id = ?1")
        .and_then(|mut st| st.query_row([tag_id], |r| r.get(0)))
        .unwrap_or(0)
}

/// Adds the tag to these files (files that already carry it are unchanged;
/// the tag goes last in each file's tag order). O(selected files).
pub fn tag_file_ids(file_ids: &[i64], tag_id: i64) -> Result<(), String> {
    let ids: HashSet<i64> = file_ids.iter().copied().collect();
    with_store_mut(|s| {
        if !s.tags.iter().any(|t| t.id == tag_id) {
            return Err(format!("Tag #{} not found", tag_id));
        }
        for id in &ids {
            s.files.execute(
                "INSERT OR IGNORE INTO file_tags(file_id, tag_id) SELECT id, ?2 FROM files WHERE id = ?1",
                &[id, &tag_id],
            );
        }
        Ok(())
    })
}

pub fn untag_file_ids(file_ids: &[i64], tag_id: i64) {
    let ids: HashSet<i64> = file_ids.iter().copied().collect();
    with_store_mut(|s| {
        for id in &ids {
            s.files.execute("DELETE FROM file_tags WHERE file_id = ?1 AND tag_id = ?2", &[id, &tag_id]);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::query::FileRow;
    use crate::store::test_support::isolated_store;
    use tempfile::tempdir;

    #[test]
    fn tag_lifecycle_with_counts() {
        let t = tempdir().unwrap();
        let _g = isolated_store(t.path());
        with_store_mut(|s| {
            s.files.push(FileRow { id: 1, ..Default::default() });
            s.files.push(FileRow { id: 2, ..Default::default() });
        });
        assert!(list_all_tags().is_empty(), "no fake default tags");

        let tag = create_new_tag("Work".into(), Some(" ".into()), None).unwrap();
        assert_eq!(tag.category, None);
        let dup = create_new_tag("work".into(), None, None).unwrap();
        assert_eq!(dup.id, tag.id, "duplicate names reuse the tag");

        tag_file_ids(&[1, 2], tag.id).unwrap();
        tag_file_ids(&[1], tag.id).unwrap(); // idempotent
        assert_eq!(list_all_tags()[0].count, Some(2));

        untag_file_ids(&[2], tag.id);
        assert_eq!(list_all_tags()[0].count, Some(1));

        let upd = update_existing_tag(tag.id, "Job".into(), Some("Life".into()), Some("#fff".into())).unwrap();
        assert_eq!(upd.name, "Job");

        delete_existing_tag(tag.id);
        assert!(list_all_tags().is_empty());
        assert!(with_store(|s| s.files.all().iter().all(|f| f.tag_ids.is_empty())));
        assert!(create_new_tag("  ".into(), None, None).is_err());
    }
}
