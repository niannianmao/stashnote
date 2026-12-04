use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Record {
    pub id: String,
    #[serde(rename = "type")]
    pub record_type: String,
    pub title: String,
    pub tags: Vec<String>,
    pub payload: serde_json::Value,
    pub search_text: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub version: i64,
    pub device_id: String,
    pub revision: i64,
    #[serde(default)]
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordInput {
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub record_type: String,
    pub title: String,
    pub tags: Vec<String>,
    pub payload: serde_json::Value,
    pub search_text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AttachmentMeta {
    pub id: String,
    pub record_id: String,
    pub filename: String,
    pub mime: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ArchiveData {
    pub records: Vec<Record>,
    pub attachments: Vec<AttachmentMeta>,
    #[serde(default)]
    pub attachment_bytes: HashMap<String, Vec<u8>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
    pub format: String,
    pub schema_version: u32,
    pub app_version: String,
    pub created_at: i64,
    pub device_id: String,
    pub hash: String,
    pub record_count: usize,
    pub attachment_count: usize,
}
