use crate::models::Record;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize)]
pub struct Conflict {
    pub id: String,
    pub local_title: String,
    pub remote_title: String,
    pub local_kind: String,
    pub remote_kind: String,
}

#[derive(Debug, Serialize)]
pub struct SyncPreview {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub conflicts: Vec<Conflict>,
}

#[derive(Debug, Deserialize)]
pub struct ConflictResolution {
    pub id: String,
    pub choice: String,
}

#[derive(Debug)]
pub struct Plan {
    pub to_upsert: Vec<Record>,
    pub to_delete: Vec<String>,
    pub conflicts: Vec<Conflict>,
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
}

fn map_of(records: &[Record]) -> HashMap<String, Record> {
    records.iter().map(|r| (r.id.clone(), r.clone())).collect()
}

fn kind_of(record: Option<&Record>) -> &'static str {
    match record {
        Some(r) if r.deleted_at.is_some() => "deleted",
        Some(_) => "modified",
        None => "absent",
    }
}

fn title_of(record: Option<&Record>) -> String {
    record.map(|r| r.title.clone()).unwrap_or_default()
}

pub fn compute_plan(local: &[Record], remote: &[Record], base: &[Record]) -> Plan {
    let lmap = map_of(local);
    let rmap = map_of(remote);
    let bmap = map_of(base);
    let mut ids: HashSet<String> = HashSet::new();
    ids.extend(lmap.keys().cloned());
    ids.extend(rmap.keys().cloned());
    ids.extend(bmap.keys().cloned());

    let mut plan = Plan {
        to_upsert: Vec::new(),
        to_delete: Vec::new(),
        conflicts: Vec::new(),
        added: 0,
        updated: 0,
        unchanged: 0,
    };

    let mut sorted_ids: Vec<String> = ids.into_iter().collect();
    sorted_ids.sort();

    for id in sorted_ids {
        let b = bmap.get(&id);
        let l = lmap.get(&id);
        let r = rmap.get(&id);

        if l == r {
            plan.unchanged += 1;
            continue;
        }

        let local_changed = l != b;
        let remote_changed = r != b;

        if local_changed && !remote_changed {
            continue;
        }
        if !local_changed && remote_changed {
            match r {
                Some(record) if record.deleted_at.is_none() => {
                    plan.to_upsert.push(record.clone());
                    if b.is_none() {
                        plan.added += 1;
                    } else {
                        plan.updated += 1;
                    }
                }
                _ => {
                    plan.to_delete.push(id.clone());
                    plan.updated += 1;
                }
            }
            continue;
        }

        plan.conflicts.push(Conflict {
            id: id.clone(),
            local_title: title_of(l),
            remote_title: title_of(r),
            local_kind: kind_of(l).to_string(),
            remote_kind: kind_of(r).to_string(),
        });
    }

    plan
}

pub fn apply_resolutions(
    plan: &mut Plan,
    resolutions: &[ConflictResolution],
    local: &[Record],
    remote: &[Record],
) {
    let lmap = map_of(local);
    let rmap = map_of(remote);
    let mut handled: HashSet<String> = HashSet::new();

    for resolution in resolutions {
        handled.insert(resolution.id.clone());
        let l = lmap.get(&resolution.id);
        let r = rmap.get(&resolution.id);
        match resolution.choice.as_str() {
            "remote" => {
                if let Some(record) = r {
                    if record.deleted_at.is_none() {
                        plan.to_upsert.push(record.clone());
                    } else {
                        plan.to_delete.push(resolution.id.clone());
                    }
                } else {
                    plan.to_delete.push(resolution.id.clone());
                }
            }
            "both" => {
                if let (Some(lr), Some(rr)) = (l, r) {
                    if lr.deleted_at.is_none() && rr.deleted_at.is_none() {
                        let mut copy = lr.clone();
                        copy.id = uuid::Uuid::new_v4().to_string();
                        copy.title = format!("{}（本地副本）", lr.title);
                        copy.created_at = chrono::Utc::now().timestamp();
                        copy.updated_at = copy.created_at;
                        copy.revision = 1;
                        copy.version = 1;
                        plan.to_upsert.push(copy);
                        plan.to_upsert.push(rr.clone());
                    } else {
                        let survivor = if rr.deleted_at.is_none() { Some(rr) } else { Some(lr) };
                        if let Some(record) = survivor {
                            if record.deleted_at.is_none() {
                                plan.to_upsert.push(record.clone());
                            }
                        }
                    }
                } else if let Some(record) = r.or(l) {
                    if record.deleted_at.is_none() {
                        plan.to_upsert.push(record.clone());
                    }
                }
            }
            "delete" => {
                plan.to_delete.push(resolution.id.clone());
            }
            _ => {
                if let Some(record) = l {
                    if record.deleted_at.is_none() {
                        plan.to_upsert.push(record.clone());
                    } else {
                        plan.to_delete.push(resolution.id.clone());
                    }
                } else if let Some(record) = r {
                    if record.deleted_at.is_none() {
                        plan.to_upsert.push(record.clone());
                    }
                }
            }
        }
    }

    for conflict in &plan.conflicts.clone() {
        if handled.contains(&conflict.id) {
            continue;
        }
        let l = lmap.get(&conflict.id);
        let r = rmap.get(&conflict.id);
        let survivor = if conflict.local_kind != "deleted" { l } else { r };
        if let Some(record) = survivor {
            if record.deleted_at.is_none() {
                plan.to_upsert.push(record.clone());
            }
        } else {
            plan.to_delete.push(conflict.id.clone());
        }
    }

    plan.conflicts.clear();
}

pub fn preview_of(plan: &Plan) -> SyncPreview {
    SyncPreview {
        added: plan.added,
        updated: plan.updated,
        unchanged: plan.unchanged,
        conflicts: plan.conflicts.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Record;
    use serde_json::json;

    fn rec(id: &str, title: &str, updated: i64, deleted: bool) -> Record {
        Record {
            id: id.to_string(),
            record_type: "note".to_string(),
            title: title.to_string(),
            tags: vec![],
            payload: json!({ "html": format!("<p>{title}</p>") }),
            search_text: title.to_string(),
            created_at: 1,
            updated_at: updated,
            deleted_at: if deleted { Some(updated) } else { None },
            version: 1,
            device_id: "device".to_string(),
            revision: 1,
            pinned: false,
        }
    }

    #[test]
    fn remote_only_change_is_adopted() {
        let base = vec![rec("a", "v1", 1, false)];
        let local = vec![rec("a", "v1", 1, false)];
        let remote = vec![rec("a", "v2", 2, false)];
        let plan = compute_plan(&local, &remote, &base);
        assert_eq!(plan.to_upsert.len(), 1);
        assert_eq!(plan.to_upsert[0].title, "v2");
        assert!(plan.conflicts.is_empty());
    }

    #[test]
    fn local_only_change_is_kept() {
        let base = vec![rec("a", "v1", 1, false)];
        let local = vec![rec("a", "local", 2, false)];
        let remote = vec![rec("a", "v1", 1, false)];
        let plan = compute_plan(&local, &remote, &base);
        assert!(plan.to_upsert.is_empty());
        assert!(plan.to_delete.is_empty());
        assert!(plan.conflicts.is_empty());
    }

    #[test]
    fn both_changed_produces_conflict() {
        let base = vec![rec("a", "v1", 1, false)];
        let local = vec![rec("a", "local", 2, false)];
        let remote = vec![rec("a", "remote", 3, false)];
        let plan = compute_plan(&local, &remote, &base);
        assert_eq!(plan.conflicts.len(), 1);
    }

    #[test]
    fn remote_deletion_is_applied() {
        let base = vec![rec("a", "v1", 1, false)];
        let local = vec![rec("a", "v1", 1, false)];
        let remote = vec![rec("a", "v1", 2, true)];
        let plan = compute_plan(&local, &remote, &base);
        assert_eq!(plan.to_delete.len(), 1);
    }

    #[test]
    fn resolution_remote_wins() {
        let base = vec![rec("a", "v1", 1, false)];
        let local = vec![rec("a", "local", 2, false)];
        let remote = vec![rec("a", "remote", 3, false)];
        let mut plan = compute_plan(&local, &remote, &base);
        apply_resolutions(
            &mut plan,
            &[ConflictResolution { id: "a".to_string(), choice: "remote".to_string() }],
            &local,
            &remote,
        );
        assert_eq!(plan.to_upsert.len(), 1);
        assert_eq!(plan.to_upsert[0].title, "remote");
        assert!(plan.conflicts.is_empty());
    }
}
