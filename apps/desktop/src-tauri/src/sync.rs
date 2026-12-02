//! GitHub 加密同步。
//!
//! 完整配置、系统凭据和私钥在本机经 Argon2 + AES-GCM 加密后上传。
//! 凭据和私钥仅在 Rust 后端处理，不通过前端 IPC 返回。

#[path = "sync_bundle.rs"]
pub(crate) mod bundle;

#[path = "sync_pairing.rs"]
pub(crate) mod pairing;
#[cfg(any(target_os = "android", test))]
#[path = "sync_mobile.rs"]
pub(crate) mod mobile;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::Argon2;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use rand::{rngs::OsRng, RngCore};
use reqwest::{Client, Response, StatusCode};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::servers::ServerRecord;

const SYNC_SERVICE: &str = "dssh.sync";
const PAT_ACCOUNT: &str = "github_pat";
const PASSWORD_ACCOUNT: &str = "sync_password";
const SYNC_FILE: &str = "dssh-sync.json.enc";
const GITHUB_API: &str = "https://api.github.com";
const REMOTE_CHANGED: &str = "远端有更新，请先拉取";
static SYNC_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn error(message: &str) -> SyncError {
    SyncError::Other(message.into())
}

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error("{0}")]
    Other(String),
}

impl serde::Serialize for SyncError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncTestResult {
    pub repository: String,
    pub exists: bool,
    pub private: bool,
    pub full_name: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct EncryptedSyncFile {
    v: u8,
    kdf: KdfInfo,
    nonce: String,
    data: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct KdfInfo {
    salt: String,
}

#[derive(Debug, Deserialize)]
struct GitHubRepository {
    private: bool,
    full_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubContent {
    content: Option<String>,
    sha: String,
}

#[derive(Deserialize)]
struct GitHubPutResult {
    content: GitHubContent,
}

#[derive(Debug, Serialize)]
struct GitHubPutBody<'a> {
    message: &'a str,
    content: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    sha: Option<&'a str>,
}

fn sync_service() -> &'static str {
    // The mock build must not read or replace credentials used for real GitHub sync.
    #[cfg(debug_assertions)]
    if github_api() != GITHUB_API {
        return "dssh.sync.debug";
    }
    SYNC_SERVICE
}

fn keyring_value(account: &str) -> Option<String> {
    crate::credentials::Entry::new(sync_service(), account)
        .ok()?
        .get_password()
        .ok()
}

fn save_keyring_value(account: &str, value: &str) -> Result<(), SyncError> {
    crate::credentials::Entry::new(sync_service(), account)
        .and_then(|entry| entry.set_password(value))
        .map_err(|error| SyncError::Other(format!("系统 keyring 写入失败: {error}")))
}

fn resolve_secret(
    provided: Option<String>,
    account: &str,
    label: &str,
) -> Result<String, SyncError> {
    // 空输入代表“已保存（留空保持不变）”，不会覆盖 keyring 中已有值。
    if let Some(value) = provided.filter(|value| !value.is_empty()) {
        save_keyring_value(account, &value)?;
        return Ok(value);
    }
    keyring_value(account).ok_or_else(|| SyncError::Other(format!("请先提供{label}")))
}

fn validate_repository(repository: &str) -> Result<(&str, &str), SyncError> {
    let mut parts = repository.split('/');
    let owner = parts.next().unwrap_or_default();
    let name = parts.next().unwrap_or_default();
    if owner.is_empty()
        || name.is_empty()
        || parts.next().is_some()
        || owner == "."
        || owner == ".."
        || name == "."
        || name == ".."
        || ![owner, name].into_iter().all(|part| {
            part.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        })
    {
        return Err(SyncError::Other("仓库格式应为 owner/name".to_string()));
    }
    Ok((owner, name))
}

fn github_api() -> &'static str {
    // This override is compiled out of release builds and only accepts a numeric
    // loopback address, so test traffic cannot be redirected to an external host.
    #[cfg(debug_assertions)]
    if let Some(value) = option_env!("DSSH_DEBUG_GITHUB_API") {
        if let Ok(url) = reqwest::Url::parse(value) {
            if url.scheme() == "http"
                && url.host_str() == Some("127.0.0.1")
                && url.port().is_some()
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none()
            {
                return value.trim_end_matches('/');
            }
        }
    }
    GITHUB_API
}

fn github_client() -> Result<Client, SyncError> {
    let builder = Client::builder().user_agent("dssh-sync");
    #[cfg(debug_assertions)]
    let builder = if github_api() != GITHUB_API {
        builder.no_proxy().redirect(reqwest::redirect::Policy::none())
    } else {
        builder
    };
    builder
        .build()
        .map_err(|error| SyncError::Other(format!("创建 HTTPS 客户端失败: {error}")))
}

fn contents_url(repository: &str) -> Result<String, SyncError> {
    validate_repository(repository)?;
    Ok(format!(
        "{}/repos/{repository}/contents/{SYNC_FILE}", github_api()
    ))
}

async fn report_failure(response: Response) -> SyncError {
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    let reason = match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "GitHub PAT 无效或权限不足".to_string(),
        StatusCode::NOT_FOUND => "GitHub 仓库不存在，或 PAT 无权访问".to_string(),
        _ => {
            let detail = if body.is_empty() {
                String::new()
            } else {
                format!(": {body}")
            };
            format!("GitHub API 请求失败（{status}）{detail}")
        }
    };
    SyncError::Other(reason)
}

async fn get_contents(
    client: &Client,
    repository: &str,
    pat: &str,
) -> Result<Option<GitHubContent>, SyncError> {
    get_contents_at(client, &contents_url(repository)?, pat).await
}

async fn get_contents_at(
    client: &Client,
    url: &str,
    pat: &str,
) -> Result<Option<GitHubContent>, SyncError> {
    let response = client
        .get(url)
        .bearer_auth(pat)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| SyncError::Other(format!("连接 GitHub 失败: {error}")))?;
    if response.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(report_failure(response).await);
    }
    response
        .json::<GitHubContent>()
        .await
        .map(Some)
        .map_err(|error| SyncError::Other(format!("GitHub 响应格式异常: {error}")))
}

fn encrypt_bundle(payload: &impl Serialize, password: &str) -> Result<Vec<u8>, SyncError> {
    let mut salt = [0_u8; 16];
    OsRng.fill_bytes(&mut salt);
    let mut key = [0_u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), &salt, &mut key)
        .map_err(|error| SyncError::Other(format!("生成加密密钥失败: {error}")))?;

    let mut nonce_bytes = [0_u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|error| SyncError::Other(format!("初始化加密失败: {error}")))?;
    let plain = serde_json::to_vec(payload)
        .map_err(|error| SyncError::Other(format!("读取服务器配置失败: {error}")))?;
    let data = cipher
        .encrypt(Nonce::from_slice(&nonce_bytes), plain.as_ref())
        .map_err(|_| SyncError::Other("加密服务器配置失败".to_string()))?;
    let envelope = EncryptedSyncFile {
        v: 2,
        kdf: KdfInfo {
            salt: BASE64.encode(salt),
        },
        nonce: BASE64.encode(nonce_bytes),
        data: BASE64.encode(data),
    };
    serde_json::to_vec(&envelope)
        .map_err(|error| SyncError::Other(format!("生成同步文件失败: {error}")))
}

fn decrypt_file(raw: &[u8], password: &str) -> Result<(u8, Vec<u8>), SyncError> {
    if raw.len() > 900 * 1024 {
        return Err(SyncError::Other("同步文件超过 900 KB 限制".into()));
    }
    let envelope: EncryptedSyncFile = serde_json::from_slice(raw)
        .map_err(|_| SyncError::Other("同步文件损坏或格式不受支持".to_string()))?;
    if envelope.v != 1 && envelope.v != 2 {
        return Err(SyncError::Other("同步文件版本不受支持".to_string()));
    }
    let salt = BASE64
        .decode(envelope.kdf.salt)
        .map_err(|_| SyncError::Other("同步文件损坏（salt 无效）".to_string()))?;
    let nonce = BASE64
        .decode(envelope.nonce)
        .map_err(|_| SyncError::Other("同步文件损坏（nonce 无效）".to_string()))?;
    let data = BASE64
        .decode(envelope.data)
        .map_err(|_| SyncError::Other("同步文件损坏（密文无效）".to_string()))?;
    if salt.len() != 16 || nonce.len() != 12 {
        return Err(SyncError::Other("同步文件损坏（加密参数无效）".to_string()));
    }
    let mut key = [0_u8; 32];
    Argon2::default()
        .hash_password_into(password.as_bytes(), &salt, &mut key)
        .map_err(|error| SyncError::Other(format!("生成解密密钥失败: {error}")))?;
    let cipher = Aes256Gcm::new_from_slice(&key)
        .map_err(|error| SyncError::Other(format!("初始化解密失败: {error}")))?;
    let plain = cipher
        .decrypt(Nonce::from_slice(&nonce), data.as_ref())
        .map_err(|_| SyncError::Other("同步密码错误或文件损坏（AES-GCM 认证失败）".to_string()))?;
    Ok((envelope.v, plain))
}

fn decode_bundle(version: u8, plain: &[u8]) -> Result<bundle::Bundle, SyncError> {
    if version == 1 {
        let records: Vec<ServerRecord> = serde_json::from_slice(plain)
            .map_err(|_| SyncError::Other("旧版备份格式无效".into()))?;
        Ok(bundle::Bundle {
            team_service: None,
            ai_keys: Default::default(),
            entries: records
                .into_iter()
                .map(|record| bundle::Entry {
                    record,
                    password: None,
                    passphrase: None,
                    private_key: None,
                })
                .collect(),
            ui_state: Default::default(),
            legacy: true,
        })
    } else {
        serde_json::from_slice(plain).map_err(|_| SyncError::Other("完整备份格式无效".into()))
    }
}

/// 测试 PAT 和仓库可达性；不会读取或修改同步文件。
#[tauri::command]
pub async fn sync_test(
    pat: Option<String>,
    repository: String,
) -> Result<SyncTestResult, SyncError> {
    let pat = resolve_secret(pat, PAT_ACCOUNT, "GitHub PAT")?;
    let (owner, name) = validate_repository(&repository)?;
    let client = github_client()?;
    let response = client
        .get(format!("{}/repos/{owner}/{name}", github_api()))
        .bearer_auth(&pat)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| SyncError::Other(format!("连接 GitHub 失败: {error}")))?;
    if !response.status().is_success() {
        return Err(report_failure(response).await);
    }
    let metadata = response
        .json::<GitHubRepository>()
        .await
        .map_err(|error| SyncError::Other(format!("GitHub 仓库响应格式异常: {error}")))?;
    // 先把借用了 repository 的 full_name 算出来，才能在结构体里 move repository。
    let full_name = metadata
        .full_name
        .unwrap_or_else(|| format!("{owner}/{name}"));
    Ok(SyncTestResult {
        repository,
        exists: true,
        private: metadata.private,
        full_name,
    })
}

fn decrypt_bundle(raw: &[u8], password: &str) -> Result<bundle::Bundle, SyncError> {
    let (version, plain) = decrypt_file(raw, password)?;
    decode_bundle(version, &plain)
}

async fn checked_upload_content(
    client: &Client,
    repository: &str,
    pat: &str,
    expected_sha: Option<&str>,
) -> Result<Option<GitHubContent>, SyncError> {
    let existing = get_contents(client, repository, pat).await?;
    check_remote_sha(expected_sha, existing.as_ref().map(|content| content.sha.as_str()))?;
    Ok(existing)
}

impl GitHubContent {
    fn encrypted(&self) -> Result<Vec<u8>, SyncError> {
        let encoded = self.content.as_ref().ok_or_else(|| error("GitHub 同步文件缺少内容"))?;
        BASE64.decode(encoded.replace(['\n', '\r'], ""))
            .map_err(|_| error("GitHub 同步文件不是有效的 Base64"))
    }
}

fn check_remote_sha(expected: Option<&str>, actual: Option<&str>) -> Result<(), SyncError> {
    if expected != actual {
        return Err(error(REMOTE_CHANGED));
    }
    Ok(())
}

fn baseline_account(repository: &str) -> String {
    format!("github_sha:{}", repository.to_ascii_lowercase())
}

async fn put_contents(
    client: &Client,
    repository: &str,
    pat: &str,
    expected_sha: Option<&str>,
    encrypted: &[u8],
) -> Result<String, SyncError> {
    put_contents_at(client, &contents_url(repository)?, pat, expected_sha, encrypted).await
}

async fn put_contents_at(
    client: &Client,
    url: &str,
    pat: &str,
    expected_sha: Option<&str>,
    encrypted: &[u8],
) -> Result<String, SyncError> {
    if encrypted.len() > 900 * 1024 {
        return Err(error("完整备份超过 900 KB，请检查私钥文件和界面配置大小"));
    }
    let response = client
        .put(url)
        .bearer_auth(pat)
        .header("Accept", "application/vnd.github+json")
        .json(&GitHubPutBody {
            message: "同步 dssh 服务器配置",
            content: &BASE64.encode(encrypted),
            sha: expected_sha,
        })
        .send()
        .await
        .map_err(|error| SyncError::Other(format!("连接 GitHub 失败: {error}")))?;
    if response.status() == StatusCode::CONFLICT || response.status() == StatusCode::UNPROCESSABLE_ENTITY {
        // PUT carries the same SHA checked before collection. GitHub rejects a stale SHA.
        let latest = get_contents_at(client, url, pat).await?;
        check_remote_sha(expected_sha, latest.as_ref().map(|content| content.sha.as_str()))?;
    }
    if !response.status().is_success() {
        return Err(report_failure(response).await);
    }
    response.json::<GitHubPutResult>().await
        .map(|result| result.content.sha)
        .map_err(|_| error("已上传但无法读取远端版本，请先拉取"))
}

/// 上传加密的完整备份。
#[tauri::command]
pub async fn sync_upload(
    app: AppHandle,
    pat: Option<String>,
    repository: String,
    password: Option<String>,
    ui_state: Option<bundle::UiState>,
) -> Result<String, SyncError> {
    let _guard = SYNC_LOCK.lock().await;
    let pat = resolve_secret(pat, PAT_ACCOUNT, "GitHub PAT")?;
    let password = resolve_secret(password, PASSWORD_ACCOUNT, "同步密码")?;
    let client = github_client()?;
    let account = baseline_account(&repository);
    let expected = keyring_value(&account);
    checked_upload_content(&client, &repository, &pat, expected.as_deref()).await?;
    let local = bundle::collect(&app, ui_state.unwrap_or_default()).await?;
    let encrypted = encrypt_bundle(&local, &password)?;
    let sha = put_contents(&client, &repository, &pat, expected.as_deref(), &encrypted).await?;
    save_keyring_value(&account, &sha)
        .map_err(|_| error("已上传但无法保存远端版本，请先拉取"))?;
    Ok(format!(
        "已加密上传 {} 个连接及凭据、私钥、团队服务配置与凭据 和界面配置",
        local.entries.len()
    ))
}

/// 下载并整体替换本机配置，保留 servers.json.bak。
#[tauri::command]
pub async fn sync_download(
    app: AppHandle,
    pat: Option<String>,
    repository: String,
    password: Option<String>,
) -> Result<bundle::RestoreResult, SyncError> {
    let _guard = SYNC_LOCK.lock().await;
    let pat = resolve_secret(pat, PAT_ACCOUNT, "GitHub PAT")?;
    let password = resolve_secret(password, PASSWORD_ACCOUNT, "同步密码")?;
    let client = github_client()?;
    let content = get_contents(&client, &repository, &pat)
        .await?
        .ok_or_else(|| error("GitHub 中不存在 dssh-sync.json.enc"))?;
    let payload = decrypt_bundle(&content.encrypted()?, &password)?;
    let result = bundle::restore(&app, payload).await?;
    save_keyring_value(&baseline_account(&repository), &content.sha)
        .map_err(|_| error("已恢复但无法保存远端版本，请检查系统凭据库后重新拉取"))?;
    Ok(result)
}

#[cfg(test)]
#[path = "sync_real_github_tests.rs"]
mod real_github_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn upload_requires_the_baseline_sha_or_an_empty_remote() {
        assert!(check_remote_sha(None, None).is_ok());
        assert!(check_remote_sha(Some("same"), Some("same")).is_ok());
        for (expected, actual) in [
            (None, Some("existing")),
            (Some("pulled"), Some("changed")),
            (Some("pulled"), None),
        ] {
            assert_eq!(check_remote_sha(expected, actual).unwrap_err().to_string(), REMOTE_CHANGED);
        }
        assert_eq!(baseline_account("Owner/Repo"), baseline_account("owner/repo"));
        assert_ne!(baseline_account("owner/repo"), baseline_account("owner/other"));
    }

    #[test]
    fn full_backup_encrypts_secrets_and_round_trips() {
        let mut payload = bundle::sample_bundle();
        payload.team_service = Some(crate::team_service::sync_config::Backup {
            endpoint: "wss://team.example.invalid/api/v1/team/ws".into(),
            projects: vec!["example-project".into()], token: "synthetic-team-token".into(),
        });
        let encrypted = encrypt_bundle(&payload, "synthetic-sync-password").unwrap();
        let text = String::from_utf8(encrypted.clone()).unwrap();
        assert!(!text.contains("synthetic-team-token"));
        assert!(!text.contains("teamService"));
        for secret in [
            "synthetic-ssh-password",
            "synthetic-key-passphrase",
            "synthetic-private-key-bytes",
            "example.invalid",
            "empty/child",
        ] {
            assert!(!text.contains(secret));
        }
        let restored = decrypt_bundle(&encrypted, "synthetic-sync-password").unwrap();
        assert_eq!(restored.team_service.as_ref().unwrap().token, "synthetic-team-token");
        assert_eq!(restored.team_service.as_ref().unwrap().projects, vec!["example-project"]);
        assert_eq!(restored.entries[0].password, payload.entries[0].password);
        assert_eq!(
            restored.entries[0].private_key,
            payload.entries[0].private_key
        );
        assert_eq!(
            restored.entries[0].passphrase,
            payload.entries[0].passphrase
        );
        assert_eq!(restored.ui_state, payload.ui_state);
        assert_ne!(
            encrypted,
            encrypt_bundle(&payload, "synthetic-sync-password").unwrap()
        );
        assert!(decrypt_bundle(&encrypted, "wrong-password").is_err());
        let mut envelope: EncryptedSyncFile = serde_json::from_slice(&encrypted).unwrap();
        let mut data = BASE64.decode(&envelope.data).unwrap();
        data[0] ^= 1;
        envelope.data = BASE64.encode(data);
        assert!(decrypt_bundle(
            &serde_json::to_vec(&envelope).unwrap(),
            "synthetic-sync-password"
        )
        .is_err());
    }
    #[test]
    fn team_locks_encrypted_roundtrip_and_old_global_only_restore() {
        let mut payload=bundle::sample_bundle();payload.entries.clear();
        let identity=serde_json::json!(["service","https://team.example.invalid/api/v1","example-project"]).to_string();
        let settings=serde_json::json!({"boardUrl":"","terminalLinks":true,"lockedProject":"global-default","teamLocks":{identity.clone():""}});
        payload.ui_state.insert("dssh.task-lookup.v1".into(),settings.to_string());
        bundle::validate_ui(&payload.ui_state).unwrap();
        let encrypted=encrypt_bundle(&payload,"test-sync-password").unwrap();
        assert!(!String::from_utf8_lossy(&encrypted).contains("global-default"));
        let restored=decrypt_bundle(&encrypted,"test-sync-password").unwrap();
        let dir=std::env::temp_dir().join(format!("dssh-team-lock-sync-{}",rand::random::<u64>()));std::fs::create_dir(&dir).unwrap();
        let result=bundle::restore_at_with(&dir.join("servers.json"),restored,||Ok(())).unwrap();
        let actual:serde_json::Value=serde_json::from_str(&result.ui_state["dssh.task-lookup.v1"]).unwrap();
        assert_eq!(actual,settings);
        let mut old=payload;let mut old_settings=settings;old_settings.as_object_mut().unwrap().remove("teamLocks");
        old.ui_state.insert("dssh.task-lookup.v1".into(),old_settings.to_string());
        let encrypted=encrypt_bundle(&old,"test-sync-password").unwrap();
        let old=decrypt_bundle(&encrypted,"test-sync-password").unwrap();
        let result=bundle::restore_at_with(&dir.join("servers.json"),old,||Ok(())).unwrap();
        let actual:serde_json::Value=serde_json::from_str(&result.ui_state["dssh.task-lookup.v1"]).unwrap();
        assert_eq!(actual,old_settings);assert!(actual.get("teamLocks").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn reads_original_v1_backups_without_inventing_credentials() {
        let salt = [1u8; 16];
        let nonce = [2u8; 12];
        let mut key = [0u8; 32];
        Argon2::default()
            .hash_password_into(b"legacy-password", &salt, &mut key)
            .unwrap();
        let records = vec![bundle::sample_bundle().entries.remove(0).record];
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let data = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                serde_json::to_vec(&records).unwrap().as_slice(),
            )
            .unwrap();
        let envelope = EncryptedSyncFile {
            v: 1,
            kdf: KdfInfo {
                salt: BASE64.encode(salt),
            },
            nonce: BASE64.encode(nonce),
            data: BASE64.encode(data),
        };
        let restored =
            decrypt_bundle(&serde_json::to_vec(&envelope).unwrap(), "legacy-password").unwrap();
        assert!(restored.legacy);
        assert!(restored.entries[0].password.is_none());
        assert!(restored.entries[0].private_key.is_none());
        assert!(restored.ui_state.is_empty());
    }
}
