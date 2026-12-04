use crate::models::{ArchiveData, Manifest, Record};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::{Cursor, Read, Seek, Write};
use std::path::Path;
use zip::write::FileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const SCHEMA_VERSION: u32 = 1;
const FORMAT: &str = "stashnote";
const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

fn compute_hash(records_json: &[u8], attachments: &[(String, Vec<u8>)]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(records_json);
    let mut sorted = attachments.to_vec();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    for (id, data) in sorted {
        hasher.update(id.as_bytes());
        hasher.update(&data);
    }
    format!("{:x}", hasher.finalize())
}

pub fn export_archive_bytes(
    data: &ArchiveData,
    device_id: &str,
) -> Result<(Vec<u8>, Manifest), String> {
    let records_json = serde_json::to_vec_pretty(&data.records).map_err(|e| e.to_string())?;
    let attachments_json = serde_json::to_vec_pretty(&data.attachments).map_err(|e| e.to_string())?;
    let attachment_pairs: Vec<(String, Vec<u8>)> = data
        .attachment_bytes
        .iter()
        .map(|(id, bytes)| (id.clone(), bytes.clone()))
        .collect();
    let hash = compute_hash(&records_json, &attachment_pairs);
    let manifest = Manifest {
        format: FORMAT.to_string(),
        schema_version: SCHEMA_VERSION,
        app_version: APP_VERSION.to_string(),
        created_at: chrono::Utc::now().timestamp(),
        device_id: device_id.to_string(),
        hash,
        record_count: data.records.len(),
        attachment_count: data.attachments.len(),
    };
    let manifest_json = serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?;

    let mut buffer = Vec::new();
    {
        let mut zip = ZipWriter::new(Cursor::new(&mut buffer));
        let options = FileOptions::default().compression_method(CompressionMethod::Deflated);

        zip.start_file("manifest.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&manifest_json).map_err(|e| e.to_string())?;

        zip.start_file("records.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&records_json).map_err(|e| e.to_string())?;

        zip.start_file("attachments.json", options)
            .map_err(|e| e.to_string())?;
        zip.write_all(&attachments_json).map_err(|e| e.to_string())?;

        for (id, bytes) in &attachment_pairs {
            zip.start_file(format!("attachments/{id}"), options)
                .map_err(|e| e.to_string())?;
            zip.write_all(bytes).map_err(|e| e.to_string())?;
        }
        zip.finish().map_err(|e| e.to_string())?;
    }
    Ok((buffer, manifest))
}

/// 同步专用：只打包记录，不含任何附件。
pub fn export_records_bytes(
    records: &[Record],
    device_id: &str,
) -> Result<(Vec<u8>, Manifest), String> {
    let data = ArchiveData {
        records: records.to_vec(),
        attachments: Vec::new(),
        attachment_bytes: HashMap::new(),
    };
    export_archive_bytes(&data, device_id)
}

pub fn export_archive(
    path: &Path,
    data: &ArchiveData,
    device_id: &str,
) -> Result<Manifest, String> {    let (bytes, manifest) = export_archive_bytes(data, device_id)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    let mut file = File::create(&tmp).map_err(|e| format!("创建归档失败: {e}"))?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    drop(file);
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| format!("覆盖归档失败: {e}"))?;
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("写入归档失败: {e}"))?;
    Ok(manifest)
}

fn read_entry<R: Read + Seek>(zip: &mut ZipArchive<R>, name: &str) -> Result<Vec<u8>, String> {
    let mut entry = zip.by_name(name).map_err(|_| format!("归档缺少 {name}"))?;
    let mut buf = Vec::new();
    entry.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

pub fn read_archive_bytes(bytes: &[u8]) -> Result<(ArchiveData, Manifest), String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("归档格式错误: {e}"))?;

    let manifest_bytes = read_entry(&mut zip, "manifest.json")?;
    let manifest: Manifest =
        serde_json::from_slice(&manifest_bytes).map_err(|e| format!("manifest 解析失败: {e}"))?;
    if manifest.format != FORMAT {
        return Err("不是 StashNote 归档包".to_string());
    }
    if manifest.schema_version > SCHEMA_VERSION {
        return Err(format!(
            "归档版本 {} 高于当前支持的版本 {}",
            manifest.schema_version, SCHEMA_VERSION
        ));
    }

    let records_bytes = read_entry(&mut zip, "records.json")?;
    let records: Vec<crate::models::Record> =
        serde_json::from_slice(&records_bytes).map_err(|e| format!("记录解析失败: {e}"))?;

    let attachments_bytes = read_entry(&mut zip, "attachments.json")?;
    let attachments: Vec<crate::models::AttachmentMeta> =
        serde_json::from_slice(&attachments_bytes).unwrap_or_default();

    let mut attachment_bytes: HashMap<String, Vec<u8>> = HashMap::new();
    for meta in &attachments {
        if let Ok(bytes) = read_entry(&mut zip, &format!("attachments/{}", meta.id)) {
            attachment_bytes.insert(meta.id.clone(), bytes);
        }
    }

    let pairs: Vec<(String, Vec<u8>)> = attachment_bytes
        .iter()
        .map(|(id, bytes)| (id.clone(), bytes.clone()))
        .collect();
    let actual_hash = compute_hash(&records_bytes, &pairs);
    if actual_hash != manifest.hash {
        return Err("归档校验失败：内容可能被修改".to_string());
    }

    Ok((
        ArchiveData {
            records,
            attachments,
            attachment_bytes,
        },
        manifest,
    ))
}

pub fn read_archive(path: &Path) -> Result<(ArchiveData, Manifest), String> {
    let bytes = std::fs::read(path).map_err(|e| format!("打开归档失败: {e}"))?;
    read_archive_bytes(&bytes)
}

pub fn copy_file(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(src, dst).map_err(|e| format!("复制文件失败: {e}"))?;
    Ok(())
}
