use crate::archive;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::time::Duration;

pub const SYNC_FILE: &str = "stashnote-sync.stashnote";
pub const SYNC_TMP: &str = ".stashnote-sync.tmp";

#[derive(Debug, Clone, serde::Serialize)]
pub struct ProbeInfo {
    pub exists: bool,
    pub record_count: usize,
}

pub struct RemoteFile {
    pub bytes: Vec<u8>,
    #[allow(dead_code)]
    pub etag: String,
}

/// 同步后端：远端只有一个固定名字的文件。
pub trait SyncBackend: Send {
    fn probe(&self) -> Result<ProbeInfo, String>;
    fn read(&self) -> Result<Option<RemoteFile>, String>;
    fn write(&self, bytes: &[u8], etag: Option<&str>) -> Result<(), String>;
}

fn sha_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn count_of(bytes: &[u8]) -> Result<usize, String> {
    let (data, _) = archive::read_archive_bytes(bytes)?;
    Ok(data.records.len())
}

// ---------------------------------------------------------------- 文件夹后端

pub struct FolderBackend {
    root: PathBuf,
}

impl FolderBackend {
    pub fn new(dir: &str) -> Result<Self, String> {
        if dir.trim().is_empty() {
            return Err("未配置同步目录".to_string());
        }
        Ok(Self {
            root: PathBuf::from(dir.trim()),
        })
    }

    fn file(&self) -> PathBuf {
        self.root.join(SYNC_FILE)
    }
}

impl SyncBackend for FolderBackend {
    fn probe(&self) -> Result<ProbeInfo, String> {
        if !self.root.exists() {
            return Err("同步目录不存在".to_string());
        }
        if !self.root.is_dir() {
            return Err("同步路径不是文件夹".to_string());
        }
        let test = self.root.join(".stashnote-write-test");
        std::fs::write(&test, b"ok").map_err(|e| format!("目录不可写: {e}"))?;
        let _ = std::fs::remove_file(&test);

        match self.read()? {
            Some(file) => Ok(ProbeInfo {
                exists: true,
                record_count: count_of(&file.bytes)?,
            }),
            None => Ok(ProbeInfo {
                exists: false,
                record_count: 0,
            }),
        }
    }

    fn read(&self) -> Result<Option<RemoteFile>, String> {
        let path = self.file();
        if !path.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("读取同步文件失败: {e}"))?;
        let etag = sha_hex(&bytes);
        Ok(Some(RemoteFile { bytes, etag }))
    }

    fn write(&self, bytes: &[u8], _etag: Option<&str>) -> Result<(), String> {
        let tmp = self.root.join(SYNC_TMP);
        std::fs::write(&tmp, bytes).map_err(|e| format!("写入临时文件失败: {e}"))?;
        let back = std::fs::read(&tmp).map_err(|e| format!("回读临时文件失败: {e}"))?;
        if back != bytes {
            let _ = std::fs::remove_file(&tmp);
            return Err("写入校验失败：回读内容不一致".to_string());
        }
        let target = self.file();
        if target.exists() {
            std::fs::remove_file(&target).map_err(|e| format!("覆盖同步文件失败: {e}"))?;
        }
        std::fs::rename(&tmp, &target).map_err(|e| format!("落盘同步文件失败: {e}"))?;
        Ok(())
    }
}

// ---------------------------------------------------------------- WebDAV 后端

pub struct WebDavBackend {
    client: reqwest::blocking::Client,
    base: String,
    user: String,
    secret: String,
}

impl WebDavBackend {
    pub fn new(url: &str, dir: &str, user: &str, secret: &str) -> Result<Self, String> {
        let url = url.trim().trim_end_matches('/');
        if url.is_empty() {
            return Err("未配置服务器地址".to_string());
        }
        if user.trim().is_empty() {
            return Err("未配置用户名".to_string());
        }
        let dir = dir.trim().trim_matches('/');
        let base = if dir.is_empty() {
            url.to_string()
        } else {
            format!("{url}/{dir}")
        };
        let client = reqwest::blocking::Client::builder()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| format!("初始化网络客户端失败: {e}"))?;
        Ok(Self {
            client,
            base,
            user: user.trim().to_string(),
            secret: secret.to_string(),
        })
    }

    fn file_url(&self) -> String {
        format!("{}/{}", self.base, SYNC_FILE)
    }

    fn tmp_url(&self) -> String {
        format!("{}/{}", self.base, SYNC_TMP)
    }

    fn dav(&self, method: &str, url: &str) -> reqwest::blocking::RequestBuilder {
        let m = reqwest::Method::from_bytes(method.as_bytes())
            .unwrap_or(reqwest::Method::GET);
        self.client
            .request(m, url)
            .basic_auth(&self.user, Some(&self.secret))
    }

    fn status_of(&self, resp: &reqwest::blocking::Response) -> u16 {
        resp.status().as_u16()
    }

    /// 确保远端目录存在，不存在就建一层。
    fn ensure_dir(&self) -> Result<(), String> {
        let body = r#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>"#;
        let resp = self
            .dav("PROPFIND", &self.base)
            .header("Depth", "0")
            .header("Content-Type", "application/xml")
            .body(body)
            .send()
            .map_err(|e| format!("连接失败: {e}"))?;
        match self.status_of(&resp) {
            200 | 207 => Ok(()),
            401 | 403 => Err("凭据无效或没有权限".to_string()),
            404 => {
                let resp = self
                    .dav("MKCOL", &self.base)
                    .send()
                    .map_err(|e| format!("创建远端目录失败: {e}"))?;
                match self.status_of(&resp) {
                    200 | 201 | 204 | 405 => Ok(()),
                    401 | 403 => Err("没有权限创建远端目录".to_string()),
                    code => Err(format!("创建远端目录失败，HTTP {code}")),
                }
            }
            code => Err(format!("访问远端目录失败，HTTP {code}")),
        }
    }
}

impl SyncBackend for WebDavBackend {
    fn probe(&self) -> Result<ProbeInfo, String> {
        self.ensure_dir()?;
        match self.read()? {
            Some(file) => Ok(ProbeInfo {
                exists: true,
                record_count: count_of(&file.bytes)?,
            }),
            None => Ok(ProbeInfo {
                exists: false,
                record_count: 0,
            }),
        }
    }

    fn read(&self) -> Result<Option<RemoteFile>, String> {
        let resp = self
            .dav("GET", &self.file_url())
            .send()
            .map_err(|e| format!("读取远端失败: {e}"))?;
        let code = self.status_of(&resp);
        match code {
            200 => {
                let etag = resp
                    .headers()
                    .get("etag")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default()
                    .to_string();
                let bytes = resp.bytes().map_err(|e| format!("读取远端内容失败: {e}"))?;
                Ok(Some(RemoteFile {
                    bytes: bytes.to_vec(),
                    etag,
                }))
            }
            404 => Ok(None),
            401 | 403 => Err("凭据无效或没有权限".to_string()),
            _ => Err(format!("读取远端失败，HTTP {code}")),
        }
    }

    fn write(&self, bytes: &[u8], _etag: Option<&str>) -> Result<(), String> {
        self.ensure_dir()?;

        // 先写临时文件，再用 MOVE 原子覆盖，避免上传中断留下半截文件。
        let resp = self
            .dav("PUT", &self.tmp_url())
            .header("Content-Type", "application/octet-stream")
            .body(bytes.to_vec())
            .send()
            .map_err(|e| format!("上传失败: {e}"))?;
        let code = self.status_of(&resp);
        if !(200..300).contains(&code) {
            let detail = resp.text().unwrap_or_default();
            let detail = detail.trim();
            if code == 401 || code == 403 {
                return Err("凭据无效或没有写入权限".to_string());
            }
            return Err(if detail.is_empty() {
                format!("上传临时文件失败，HTTP {code}")
            } else {
                format!("上传临时文件失败，HTTP {code}: {detail}")
            });
        }

        let resp = self
            .dav("MOVE", &self.tmp_url())
            .header("Destination", self.file_url())
            .header("Overwrite", "T")
            .send()
            .map_err(|e| format!("提交远端文件失败: {e}"))?;
        let mut code = self.status_of(&resp);

        // 坚果云等实现在目标已存在时不遵守 Overwrite:T，会返回 409 DuplicateName。
        // 此时先删掉旧文件再 MOVE 一次。
        if code == 409 {
            let _ = self.dav("DELETE", &self.file_url()).send();
            let retry = self
                .dav("MOVE", &self.tmp_url())
                .header("Destination", self.file_url())
                .header("Overwrite", "T")
                .send()
                .map_err(|e| format!("提交远端文件失败: {e}"))?;
            code = self.status_of(&retry);
            if !(200..300).contains(&code) {
                let detail = retry.text().unwrap_or_default();
                let detail = detail.trim();
                return Err(if detail.is_empty() {
                    format!("提交远端文件失败，HTTP {code}")
                } else {
                    format!("提交远端文件失败，HTTP {code}: {detail}")
                });
            }
        } else if !(200..300).contains(&code) {
            let detail = resp.text().unwrap_or_default();
            let detail = detail.trim();
            return Err(if detail.is_empty() {
                format!("提交远端文件失败，HTTP {code}")
            } else {
                format!("提交远端文件失败，HTTP {code}: {detail}")
            });
        }

        // 回读校验：确认远端确实是我们刚写的那份。
        match self.read()? {
            Some(file) if file.bytes == bytes => Ok(()),
            Some(_) => Err("远端校验失败：内容与本地不一致，可能有其他设备同时写入".to_string()),
            None => Err("远端校验失败：写入后文件不存在".to_string()),
        }
    }
}

pub fn build(
    backend: &str,
    dav_url: &str,
    dav_dir: &str,
    dav_user: &str,
    dav_secret: &str,
    sync_dir: &str,
) -> Result<Box<dyn SyncBackend>, String> {
    match backend {
        "webdav" => Ok(Box::new(WebDavBackend::new(
            dav_url, dav_dir, dav_user, dav_secret,
        )?)),
        "folder" => Ok(Box::new(FolderBackend::new(sync_dir)?)),
        other => Err(format!("未知的同步方式: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::Record;
    use serde_json::json;

    fn rec(id: &str, title: &str) -> Record {
        Record {
            id: id.to_string(),
            record_type: "note".to_string(),
            title: title.to_string(),
            tags: vec![],
            payload: json!({ "text": title }),
            search_text: title.to_string(),
            created_at: 1,
            updated_at: 1,
            deleted_at: None,
            version: 1,
            device_id: "dev".to_string(),
            revision: 1,
            pinned: false,
        }
    }

    #[test]
    fn folder_roundtrip() {
        let dir = std::env::temp_dir().join(format!("stashnote-folder-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let backend = FolderBackend::new(dir.to_str().unwrap()).unwrap();

        assert!(backend.read().unwrap().is_none());

        let records = vec![rec("a", "hello")];
        let (bytes, _m) = archive::export_records_bytes(&records, "dev").unwrap();
        backend.write(&bytes, None).unwrap();

        let read = backend.read().unwrap().unwrap();
        assert_eq!(read.bytes, bytes);

        let probe = backend.probe().unwrap();
        assert!(probe.exists);
        assert_eq!(probe.record_count, 1);

        // 临时文件不应残留
        assert!(!dir.join(SYNC_TMP).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync_package_has_no_attachments() {
        let records = vec![rec("a", "hello")];
        let (bytes, manifest) = archive::export_records_bytes(&records, "dev").unwrap();
        assert_eq!(manifest.attachment_count, 0);
        let (data, _) = archive::read_archive_bytes(&bytes).unwrap();
        assert!(data.attachments.is_empty());
        assert!(data.attachment_bytes.is_empty());
        assert_eq!(data.records.len(), 1);
    }

    #[test]
    fn missing_dir_is_rejected() {
        let dir = std::env::temp_dir().join(format!("stashnote-none-{}", uuid::Uuid::new_v4()));
        let backend = FolderBackend::new(dir.to_str().unwrap()).unwrap();
        assert!(backend.probe().is_err());
    }

    /// 需要可用的 WebDAV 服务（真实坚果云或 scripts/dav_mock.py）。
    /// 手动运行：
    ///   STASHNOTE_DAV_URL=http://127.0.0.1:8899/ STASHNOTE_DAV_USER=tester \
    ///   STASHNOTE_DAV_PASS=secret-pass cargo test webdav_roundtrip -- --ignored
    #[test]
    #[ignore = "需要真实或模拟的 WebDAV 服务"]
    fn webdav_roundtrip() {
        let url = std::env::var("STASHNOTE_DAV_URL").expect("缺少 STASHNOTE_DAV_URL");
        let user = std::env::var("STASHNOTE_DAV_USER").unwrap_or_default();
        let pass = std::env::var("STASHNOTE_DAV_PASS").unwrap_or_default();
        let dir = std::env::var("STASHNOTE_DAV_DIR").unwrap_or_else(|_| "StashNote".to_string());

        let backend = WebDavBackend::new(&url, &dir, &user, &pass).unwrap();
        let probe = backend.probe().unwrap();
        assert!(!probe.exists, "首次探测应为空");

        let records = vec![rec("a", "远程往返")];
        let (bytes, _m) = archive::export_records_bytes(&records, "dev").unwrap();
        backend.write(&bytes, None).unwrap();
        assert_eq!(backend.read().unwrap().unwrap().bytes, bytes);

        let probe = backend.probe().unwrap();
        assert!(probe.exists);
        assert_eq!(probe.record_count, 1);

        // 第二次写入要能覆盖旧文件
        let records2 = vec![rec("a", "v2"), rec("b", "第二条")];
        let (bytes2, _m) = archive::export_records_bytes(&records2, "dev").unwrap();
        backend.write(&bytes2, None).unwrap();
        assert_eq!(backend.read().unwrap().unwrap().bytes, bytes2);
        assert_eq!(backend.probe().unwrap().record_count, 2);
    }
}
