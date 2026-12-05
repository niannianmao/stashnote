use crate::models::{AttachmentMeta, Record, RecordInput};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub struct Db {
    conn: Connection,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| format!("打开数据库失败: {e}"))?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")
            .map_err(|e| format!("初始化数据库失败: {e}"))?;
        let db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                r#"
CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '[]',
    payload TEXT NOT NULL DEFAULT '{}',
    search_text TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    version INTEGER NOT NULL DEFAULT 1,
    device_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    pinned INTEGER NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE IF NOT EXISTS records_fts USING fts5(title, body, content='records', content_rowid='rowid');
CREATE TRIGGER IF NOT EXISTS records_ai AFTER INSERT ON records BEGIN
    INSERT INTO records_fts(rowid, title, body) VALUES (new.rowid, new.title, new.search_text);
END;
CREATE TRIGGER IF NOT EXISTS records_ad AFTER DELETE ON records BEGIN
    INSERT INTO records_fts(records_fts, rowid, title, body) VALUES('delete', old.rowid, old.title, old.search_text);
END;
CREATE TRIGGER IF NOT EXISTS records_au AFTER UPDATE ON records BEGIN
    INSERT INTO records_fts(records_fts, rowid, title, body) VALUES('delete', old.rowid, old.title, old.search_text);
    INSERT INTO records_fts(rowid, title, body) VALUES (new.rowid, new.title, new.search_text);
END;
CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    record_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
"#,
            )
            .map_err(|e| format!("数据库迁移失败: {e}"))?;
        let has_pinned: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('records') WHERE name='pinned'")
            .map_err(|e| e.to_string())?
            .exists([])
            .map_err(|e| e.to_string())?;
        if !has_pinned {
            self.conn
                .execute_batch("ALTER TABLE records ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;")
                .map_err(|e| format!("数据库迁移失败: {e}"))?;
        }
        Ok(())
    }

    pub fn get_or_create_device_id(&self) -> Result<String, String> {
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM app_meta WHERE key='device_id'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(id) = existing {
            return Ok(id);
        }
        let id = uuid::Uuid::new_v4().to_string();
        self.conn
            .execute(
                "INSERT INTO app_meta(key, value) VALUES('device_id', ?1)",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        Ok(id)
    }

    fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<Record> {
        let tags_raw: String = row.get("tags")?;
        let payload_raw: String = row.get("payload")?;
        Ok(Record {
            id: row.get("id")?,
            record_type: row.get("type")?,
            title: row.get("title")?,
            tags: serde_json::from_str(&tags_raw).unwrap_or_default(),
            payload: serde_json::from_str(&payload_raw).unwrap_or(serde_json::Value::Null),
            search_text: row.get("search_text")?,
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
            deleted_at: row.get("deleted_at")?,
            version: row.get("version")?,
            device_id: row.get("device_id")?,
            revision: row.get("revision")?,
            pinned: row.get::<_, i64>("pinned")? != 0,
        })
    }

    pub fn list_records(
        &self,
        record_type: Option<&str>,
        query: Option<&str>,
    ) -> Result<Vec<Record>, String> {
        let mut sql = String::from(
            "SELECT r.* FROM records r WHERE r.deleted_at IS NULL",
        );
        let has_type = record_type.is_some();
        let trimmed_query = query.map(|q| q.trim()).filter(|q| !q.is_empty());
        let like_pattern = trimmed_query.map(|q| {
            let escaped = q
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            format!("%{escaped}%")
        });
        if has_type {
            sql.push_str(" AND r.type = ?1");
        }
        if like_pattern.is_some() {
            let index = if has_type { "?2" } else { "?1" };
            sql.push_str(&format!(
                " AND (r.title LIKE {index} ESCAPE '\\' OR r.search_text LIKE {index} ESCAPE '\\' OR r.tags LIKE {index} ESCAPE '\\')"
            ));
        }
        sql.push_str(" ORDER BY r.pinned DESC, r.updated_at DESC");

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let type_ref = record_type.unwrap_or("");
        let rows = match (has_type, like_pattern) {
            (true, Some(pat)) => stmt.query_map(params![type_ref, pat], Self::row_to_record),
            (true, None) => stmt.query_map(params![type_ref], Self::row_to_record),
            (false, Some(pat)) => stmt.query_map(params![pat], Self::row_to_record),
            (false, None) => stmt.query_map([], Self::row_to_record),
        }
        .map_err(|e| format!("查询失败: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn get_record(&self, id: &str) -> Result<Option<Record>, String> {
        self.conn
            .query_row(
                "SELECT * FROM records WHERE id=?1",
                params![id],
                Self::row_to_record,
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn all_records(&self) -> Result<Vec<Record>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM records ORDER BY created_at ASC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::row_to_record)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn save_record(&self, input: RecordInput, device_id: &str) -> Result<Record, String> {
        let now = chrono::Utc::now().timestamp();
        let id = input.id.filter(|s| !s.is_empty()).unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let tags = serde_json::to_string(&input.tags).map_err(|e| e.to_string())?;
        let payload = serde_json::to_string(&input.payload).map_err(|e| e.to_string())?;
        if let Some(existing) = self.get_record(&id)? {
            self.conn
                .execute(
                    r#"UPDATE records SET type=?2, title=?3, tags=?4, payload=?5, search_text=?6,
                       updated_at=?7, version=version+1, revision=revision+1, device_id=?8
                       WHERE id=?1"#,
                    params![
                        id,
                        input.record_type,
                        input.title,
                        tags,
                        payload,
                        input.search_text,
                        now,
                        device_id
                    ],
                )
                .map_err(|e| format!("保存失败: {e}"))?;
            let mut record = existing;
            record.record_type = input.record_type;
            record.title = input.title;
            record.tags = input.tags;
            record.payload = input.payload;
            record.search_text = input.search_text;
            record.updated_at = now;
            record.version += 1;
            record.revision += 1;
            record.device_id = device_id.to_string();
            Ok(record)
        } else {
            self.conn
                .execute(
                    r#"INSERT INTO records(id, type, title, tags, payload, search_text, created_at,
                       updated_at, deleted_at, version, device_id, revision)
                       VALUES(?1,?2,?3,?4,?5,?6,?7,?7,NULL,1,?8,1)"#,
                    params![
                        id,
                        input.record_type,
                        input.title,
                        tags,
                        payload,
                        input.search_text,
                        now,
                        device_id
                    ],
                )
                .map_err(|e| format!("创建失败: {e}"))?;
            Ok(self.get_record(&id)?.ok_or("创建后读取失败")?)
        }
    }

    pub fn delete_record(&self, id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.conn
            .execute(
                "UPDATE records SET deleted_at=?2, updated_at=?2, version=version+1, revision=revision+1 WHERE id=?1",
                params![id, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_deleted_records(&self) -> Result<Vec<Record>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT * FROM records WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], Self::row_to_record)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn restore_record(&self, id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.conn
            .execute(
                "UPDATE records SET deleted_at=NULL, updated_at=?2, version=version+1, revision=revision+1 WHERE id=?1",
                params![id, now],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn permanently_delete_record(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute_batch("BEGIN")
            .map_err(|e| e.to_string())?;
        let result = (|| {
            self.conn
                .execute("DELETE FROM attachments WHERE record_id=?1", params![id])
                .map_err(|e| e.to_string())?;
            self.conn
                .execute("DELETE FROM records WHERE id=?1", params![id])
                .map_err(|e| e.to_string())?;
            Ok(())
        })();
        if result.is_ok() {
            self.conn
                .execute_batch("COMMIT")
                .map_err(|e| e.to_string())?;
        } else {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        result
    }

    pub fn empty_recycle_bin(&self) -> Result<usize, String> {
        self.conn
            .execute_batch("BEGIN")
            .map_err(|e| e.to_string())?;
        let result = (|| {
            self.conn
                .execute(
                    "DELETE FROM attachments WHERE record_id IN (SELECT id FROM records WHERE deleted_at IS NOT NULL)",
                    [],
                )
                .map_err(|e| e.to_string())?;
            let deleted = self
                .conn
                .execute("DELETE FROM records WHERE deleted_at IS NOT NULL", [])
                .map_err(|e| e.to_string())?;
            Ok(deleted)
        })();
        if result.is_ok() {
            self.conn
                .execute_batch("COMMIT")
                .map_err(|e| e.to_string())?;
        } else {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        result
    }

    pub fn get_meta(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row("SELECT value FROM app_meta WHERE key=?1", params![key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO app_meta(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_recycle_retention_days(&self) -> Result<u32, String> {
        Ok(self
            .get_meta("recycle_retention_days")?
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0))
    }

    pub fn set_recycle_retention_days(&self, days: u32) -> Result<(), String> {
        self.set_meta("recycle_retention_days", &days.to_string())
    }

    pub fn purge_expired_deleted(&self, days: u32) -> Result<usize, String> {
        if days == 0 {
            return Ok(0);
        }
        let cutoff = chrono::Utc::now().timestamp() - (days as i64) * 86_400;
        self.conn
            .execute_batch("BEGIN")
            .map_err(|e| e.to_string())?;
        let result = (|| {
            self.conn
                .execute(
                    "DELETE FROM attachments WHERE record_id IN (SELECT id FROM records WHERE deleted_at IS NOT NULL AND deleted_at < ?1)",
                    params![cutoff],
                )
                .map_err(|e| e.to_string())?;
            let deleted = self
                .conn
                .execute(
                    "DELETE FROM records WHERE deleted_at IS NOT NULL AND deleted_at < ?1",
                    params![cutoff],
                )
                .map_err(|e| e.to_string())?;
            Ok(deleted)
        })();
        if result.is_ok() {
            self.conn
                .execute_batch("COMMIT")
                .map_err(|e| e.to_string())?;
        } else {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        result
    }

    pub fn rename_tag(&self, old_tag: &str, new_tag: &str, device_id: &str) -> Result<usize, String> {
        let old_trimmed = old_tag.trim();
        let new_trimmed = new_tag.trim();
        if old_trimmed.is_empty() || new_trimmed.is_empty() {
            return Err("标签名不能为空".to_string());
        }
        if old_trimmed == new_trimmed {
            return Ok(0);
        }
        let records = self.all_records()?;
        let now = chrono::Utc::now().timestamp();
        self.conn
            .execute_batch("BEGIN")
            .map_err(|e| e.to_string())?;
        let result = (|| {
            let mut updated = 0usize;
            for record in records {
                if !record.tags.iter().any(|t| t == old_trimmed) {
                    continue;
                }
                let mut next_tags: Vec<String> = Vec::with_capacity(record.tags.len());
                for tag in record.tags {
                    let mapped = if tag == old_trimmed {
                        new_trimmed.to_string()
                    } else {
                        tag
                    };
                    if !next_tags.contains(&mapped) {
                        next_tags.push(mapped);
                    }
                }
                let tags_json = serde_json::to_string(&next_tags).map_err(|e| e.to_string())?;
                self.conn
                    .execute(
                        "UPDATE records SET tags=?2, updated_at=?3, version=version+1, revision=revision+1, device_id=?4 WHERE id=?1",
                        params![record.id, tags_json, now, device_id],
                    )
                    .map_err(|e| e.to_string())?;
                updated += 1;
            }
            Ok(updated)
        })();
        if result.is_ok() {
            self.conn
                .execute_batch("COMMIT")
                .map_err(|e| e.to_string())?;
        } else {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        result
    }

    pub fn delete_tag(&self, tag: &str, device_id: &str) -> Result<usize, String> {
        let trimmed = tag.trim();
        if trimmed.is_empty() {
            return Ok(0);
        }
        let records = self.all_records()?;
        let now = chrono::Utc::now().timestamp();
        self.conn
            .execute_batch("BEGIN")
            .map_err(|e| e.to_string())?;
        let result = (|| {
            let mut updated = 0usize;
            for record in records {
                if !record.tags.iter().any(|t| t == trimmed) {
                    continue;
                }
                let next_tags: Vec<String> = record
                    .tags
                    .into_iter()
                    .filter(|t| t != trimmed)
                    .collect();
                let tags_json = serde_json::to_string(&next_tags).map_err(|e| e.to_string())?;
                self.conn
                    .execute(
                        "UPDATE records SET tags=?2, updated_at=?3, version=version+1, revision=revision+1, device_id=?4 WHERE id=?1",
                        params![record.id, tags_json, now, device_id],
                    )
                    .map_err(|e| e.to_string())?;
                updated += 1;
            }
            Ok(updated)
        })();
        if result.is_ok() {
            self.conn
                .execute_batch("COMMIT")
                .map_err(|e| e.to_string())?;
        } else {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        result
    }

    pub fn set_pinned(&self, id: &str, pinned: bool) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE records SET pinned=?2, updated_at=?3, version=version+1, revision=revision+1 WHERE id=?1",
                params![id, if pinned { 1 } else { 0 }, chrono::Utc::now().timestamp()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_record(&self, record: &Record) -> Result<(), String> {
        let tags = serde_json::to_string(&record.tags).map_err(|e| e.to_string())?;
        let payload = serde_json::to_string(&record.payload).map_err(|e| e.to_string())?;
        self.conn
            .execute(
                r#"INSERT INTO records(id, type, title, tags, payload, search_text, created_at,
                   updated_at, deleted_at, version, device_id, revision, pinned)
                   VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)
                   ON CONFLICT(id) DO UPDATE SET type=excluded.type, title=excluded.title,
                   tags=excluded.tags, payload=excluded.payload, search_text=excluded.search_text,
                   created_at=excluded.created_at, updated_at=excluded.updated_at,
                   deleted_at=excluded.deleted_at, version=excluded.version,
                   device_id=excluded.device_id, revision=excluded.revision, pinned=excluded.pinned"#,
                params![
                    record.id,
                    record.record_type,
                    record.title,
                    tags,
                    payload,
                    record.search_text,
                    record.created_at,
                    record.updated_at,
                    record.deleted_at,
                    record.version,
                    record.device_id,
                    record.revision,
                    if record.pinned { 1 } else { 0 }
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn replace_all(&self, records: &[Record], attachments: &[(AttachmentMeta, Vec<u8>)]) -> Result<(), String> {
        self.conn.execute_batch("BEGIN").map_err(|e| e.to_string())?;
        let result = (|| {
            self.conn.execute("DELETE FROM attachments", []).map_err(|e| e.to_string())?;
            self.conn.execute("DELETE FROM records", []).map_err(|e| e.to_string())?;
            for record in records {
                let tags = serde_json::to_string(&record.tags).map_err(|e| e.to_string())?;
                let payload = serde_json::to_string(&record.payload).map_err(|e| e.to_string())?;
                self.conn.execute(
                    r#"INSERT INTO records(id, type, title, tags, payload, search_text, created_at,
                       updated_at, deleted_at, version, device_id, revision, pinned)
                       VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)"#,
                    params![
                        record.id, record.record_type, record.title, tags, payload,
                        record.search_text, record.created_at, record.updated_at, record.deleted_at,
                        record.version, record.device_id, record.revision,
                        if record.pinned { 1 } else { 0 }
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
            for (meta, data) in attachments {
                self.conn.execute(
                    "INSERT INTO attachments(id, record_id, filename, mime, data, created_at) VALUES(?1,?2,?3,?4,?5,?6)",
                    params![meta.id, meta.record_id, meta.filename, meta.mime, data, meta.created_at],
                )
                .map_err(|e| e.to_string())?;
            }
            Ok(())
        })();
        if result.is_ok() {
            self.conn.execute_batch("COMMIT").map_err(|e| e.to_string())?;
        } else {
            let _ = self.conn.execute_batch("ROLLBACK");
        }
        result
    }

    pub fn list_attachment_meta(&self) -> Result<Vec<AttachmentMeta>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, record_id, filename, mime, created_at FROM attachments")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AttachmentMeta {
                    id: row.get(0)?,
                    record_id: row.get(1)?,
                    filename: row.get(2)?,
                    mime: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn all_attachments(&self) -> Result<Vec<(AttachmentMeta, Vec<u8>)>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, record_id, filename, mime, created_at, data FROM attachments")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    AttachmentMeta {
                        id: row.get(0)?,
                        record_id: row.get(1)?,
                        filename: row.get(2)?,
                        mime: row.get(3)?,
                        created_at: row.get(4)?,
                    },
                    row.get::<_, Vec<u8>>(5)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn insert_attachment(&self, meta: &AttachmentMeta, data: &[u8]) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO attachments(id, record_id, filename, mime, data, created_at) VALUES(?1,?2,?3,?4,?5,?6)",
                params![meta.id, meta.record_id, meta.filename, meta.mime, data, meta.created_at],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_attachment(&self, id: &str) -> Result<Option<(AttachmentMeta, Vec<u8>)>, String> {
        self.conn
            .query_row(
                "SELECT id, record_id, filename, mime, created_at, data FROM attachments WHERE id=?1",
                params![id],
                |row| {
                    Ok((
                        AttachmentMeta {
                            id: row.get(0)?,
                            record_id: row.get(1)?,
                            filename: row.get(2)?,
                            mime: row.get(3)?,
                            created_at: row.get(4)?,
                        },
                        row.get::<_, Vec<u8>>(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn set_sync_state(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO sync_state(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_sync_state(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row("SELECT value FROM sync_state WHERE key=?1", params![key], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|e| e.to_string())
    }

    /// 只数数量，不解析 payload —— 状态轮询会频繁调用。
    pub fn count_active_records(&self) -> Result<usize, String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM records WHERE deleted_at IS NULL", [], |row| {
                row.get(0)
            })
            .map_err(|e| e.to_string())?;
        Ok(count as usize)
    }

    pub fn all_sync_state(&self) -> Result<std::collections::HashMap<String, String>, String> {        let mut stmt = self
            .conn
            .prepare("SELECT key, value FROM sync_state")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut map = std::collections::HashMap::new();
        for row in rows {
            let (k, v) = row.map_err(|e| e.to_string())?;
            map.insert(k, v);
        }
        Ok(map)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::RecordInput;
    use serde_json::json;

    fn temp_db() -> (Db, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("stashnote-test-{}.db", uuid::Uuid::new_v4()));
        let db = Db::open(&path).unwrap();
        (db, path)
    }

    #[test]
    fn crud_and_full_text_search() {
        let (db, path) = temp_db();
        let device = db.get_or_create_device_id().unwrap();
        let record = db.save_record(
            RecordInput {
                id: None,
                record_type: "note".to_string(),
                title: "购物清单".to_string(),
                tags: vec!["生活".to_string()],
                payload: json!({ "html": "<p>牛奶 鸡蛋 面包</p>" }),
                search_text: "牛奶 鸡蛋 面包".to_string(),
            },
            &device,
        ).unwrap();
        assert_eq!(db.list_records(None, None).unwrap().len(), 1);
        assert_eq!(db.list_records(Some("note"), None).unwrap().len(), 1);
        assert_eq!(db.list_records(None, Some("牛奶")).unwrap().len(), 1);
        assert_eq!(db.list_records(Some("account"), None).unwrap().len(), 0);

        let updated = db.save_record(
            RecordInput {
                id: Some(record.id.clone()),
                record_type: "note".to_string(),
                title: "购物清单 2".to_string(),
                tags: vec![],
                payload: json!({ "html": "<p>咖啡</p>" }),
                search_text: "咖啡".to_string(),
            },
            &device,
        ).unwrap();
        assert_eq!(updated.version, 2);
        assert_eq!(db.list_records(None, Some("鸡蛋")).unwrap().len(), 0);
        assert_eq!(db.list_records(None, Some("咖啡")).unwrap().len(), 1);

        db.delete_record(&record.id).unwrap();
        assert_eq!(db.list_records(None, None).unwrap().len(), 0);
        assert_eq!(db.all_records().unwrap().len(), 1);
        assert!(db.all_records().unwrap()[0].deleted_at.is_some());
        assert_eq!(db.empty_recycle_bin().unwrap(), 1);
        assert_eq!(db.all_records().unwrap().len(), 0);
        std::fs::remove_file(path).ok();
    }

    #[test]
    fn tag_rename_and_delete_and_substring_search() {
        let (db, path) = temp_db();
        let device = db.get_or_create_device_id().unwrap();
        let r1 = db.save_record(
            RecordInput {
                id: None,
                record_type: "note".to_string(),
                title: "项目计划".to_string(),
                tags: vec!["工作".to_string(), "重要".to_string()],
                payload: json!({ "text": "买牛奶和面包" }),
                search_text: "买牛奶和面包".to_string(),
            },
            &device,
        ).unwrap();
        let r2 = db.save_record(
            RecordInput {
                id: None,
                record_type: "note".to_string(),
                title: "日常".to_string(),
                tags: vec!["工作".to_string()],
                payload: json!({ "text": "hello github" }),
                search_text: "hello github".to_string(),
            },
            &device,
        ).unwrap();

        // Chinese substring and partial English search
        assert_eq!(db.list_records(None, Some("牛奶")).unwrap().len(), 1);
        assert_eq!(db.list_records(None, Some("git")).unwrap().len(), 1);
        assert_eq!(db.list_records(None, Some("重要")).unwrap().len(), 1);

        // Rename tag with deduplication when merging into existing tag
        assert_eq!(db.rename_tag("工作", "重要", &device).unwrap(), 2);
        assert_eq!(db.get_record(&r1.id).unwrap().unwrap().tags, vec!["重要".to_string()]);
        assert_eq!(db.get_record(&r2.id).unwrap().unwrap().tags, vec!["重要".to_string()]);

        // Delete tag
        assert_eq!(db.delete_tag("重要", &device).unwrap(), 2);
        assert!(db.get_record(&r1.id).unwrap().unwrap().tags.is_empty());
        assert!(db.get_record(&r2.id).unwrap().unwrap().tags.is_empty());

        std::fs::remove_file(path).ok();
    }
}
