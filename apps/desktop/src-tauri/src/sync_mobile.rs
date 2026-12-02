#[cfg(target_os = "android")]
use super::*;
use super::{bundle, error, SyncError};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[cfg(target_os = "android")]
use zeroize::{ZeroizeOnDrop, Zeroizing};

#[cfg(target_os = "android")]
const CONFIG_ACCOUNT: &str = "mobile_github_config";

#[cfg(target_os = "android")]
#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
struct MobileConfig {
    repository: String,
    pat: String,
    password: String,
    sha: Option<String>,
}

#[cfg(target_os = "android")]
fn saved_config() -> Result<MobileConfig, SyncError> {
    let raw =
        Zeroizing::new(keyring_value(CONFIG_ACCOUNT).ok_or_else(|| error("请先导入同步配置"))?);
    serde_json::from_str(&raw).map_err(|_| error("同步配置损坏，请重新导入"))
}

#[cfg(target_os = "android")]
fn save_config(config: &MobileConfig) -> Result<(), SyncError> {
    let raw = Zeroizing::new(serde_json::to_string(config).map_err(|_| error("无法保存同步配置"))?);
    save_keyring_value(CONFIG_ACCOUNT, &raw)
}

#[cfg(target_os = "android")]
async fn pull_and_save(app: &AppHandle, mut config: MobileConfig) -> Result<String, SyncError> {
    let content = get_contents(&github_client()?, &config.repository, &config.pat)
        .await?
        .ok_or_else(|| error("GitHub 中不存在 dssh-sync.json.enc，请先在桌面上传"))?;
    let payload = decrypt_bundle(&content.encrypted()?, &config.password)?;
    let count = payload.entries.len();
    // Invalidate the upload baseline before replacing local connections. A crash
    // or credential write failure cannot authorize an upload with mixed state.
    let previous = saved_config().ok();
    config.sha = None;
    save_config(&config)?;
    if let Err(reason) = bundle::restore_connections(app, payload) {
        if let Some(previous) = previous {
            save_config(&previous)?;
        }
        return Err(reason);
    }
    config.sha = Some(content.sha);
    save_config(&config).map_err(|_| error("已恢复连接但无法保存远端版本，请重新拉取"))?;
    Ok(format!("已恢复 {count} 个连接及登录凭据"))
}

#[cfg(target_os = "android")]
#[tauri::command]
pub fn mobile_sync_configured() -> bool {
    saved_config().is_ok()
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn mobile_sync_import(
    app: AppHandle,
    text: String,
    pin: String,
) -> Result<String, SyncError> {
    let _guard = SYNC_LOCK.lock().await;
    let config = pairing::open(text, pin).await?;
    pull_and_save(
        &app,
        MobileConfig {
            repository: config.repository.clone(),
            pat: config.pat.clone(),
            password: config.password.clone(),
            sha: None,
        },
    )
    .await
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn mobile_sync_download(app: AppHandle) -> Result<String, SyncError> {
    let _guard = SYNC_LOCK.lock().await;
    pull_and_save(&app, saved_config()?).await
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn mobile_sync_upload(app: AppHandle) -> Result<String, SyncError> {
    let _guard = SYNC_LOCK.lock().await;
    let mut config = saved_config()?;
    let expected_sha = config.sha.as_deref().ok_or_else(|| error(REMOTE_CHANGED))?;
    let client = github_client()?;
    let existing =
        checked_upload_content(&client, &config.repository, &config.pat, Some(expected_sha))
            .await?;
    let content = existing.ok_or_else(|| error(REMOTE_CHANGED))?;
    let (version, plain) = decrypt_file(&content.encrypted()?, &config.password)?;
    let remote = if version == 1 {
        // Promote the old list format while retaining its per-connection fields.
        let records: Vec<Value> =
            serde_json::from_slice(&plain).map_err(|_| error("旧版备份格式无效"))?;
        serde_json::json!({
            "entries": records.into_iter().map(|record| serde_json::json!({"record": record})).collect::<Vec<_>>(),
            "uiState": {},
        })
    } else {
        serde_json::from_slice(&plain).map_err(|_| error("完整备份格式无效"))?
    };
    let entries = bundle::collect_entries(&app)?;
    let count = entries.len();
    let merged = merge_connections(remote, entries)?;
    let encrypted = encrypt_bundle(&merged, &config.password)?;
    let sha = put_contents(
        &client,
        &config.repository,
        &config.pat,
        Some(expected_sha),
        &encrypted,
    )
    .await?;
    config.sha = Some(sha);
    save_config(&config).map_err(|_| error("已上传但无法保存远端版本，请先拉取"))?;
    Ok(format!("已加密上传 {count} 个连接及登录凭据"))
}

fn merge_connections(mut remote: Value, local: Vec<bundle::Entry>) -> Result<Value, SyncError> {
    let invalid = || error("远端同步文件的连接格式无效");
    let remote_entries = remote
        .get_mut("entries")
        .and_then(Value::as_array_mut)
        .ok_or_else(invalid)?;
    let mut by_id = HashMap::new();
    for entry in std::mem::take(remote_entries) {
        let id = entry["record"]["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or_else(invalid)?;
        if by_id.insert(id.to_owned(), entry).is_some() {
            return Err(invalid());
        }
    }
    let mut seen = HashSet::new();
    for mut entry in local {
        if let Some(origin) = entry.record.sync_remote_id.take() {
            entry.record.id = origin;
        }
        if !seen.insert(entry.record.id.clone()) {
            return Err(error("本机连接包含重复的同步 ID，请先拉取"));
        }
        entry.record.forwards.clear();
        entry.record.key_path = None; // A private key is portable only as bytes.
        let fresh = serde_json::to_value(entry).map_err(|_| invalid())?;
        let id = fresh["record"]["id"].as_str().ok_or_else(invalid)?;
        let merged = if let Some(mut previous) = by_id.remove(id) {
            let record = previous["record"].as_object_mut().ok_or_else(invalid)?;
            for (name, value) in fresh["record"].as_object().ok_or_else(invalid)? {
                if name != "forwards" {
                    record.insert(name.clone(), value.clone());
                }
            }
            for key in ["password", "passphrase", "privateKey"] {
                previous[key] = fresh[key].clone();
            }
            previous
        } else {
            fresh
        };
        remote_entries.push(merged);
    }
    Ok(remote)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mobile_upload_preserves_desktop_fields_under_remote_ids() {
        let mut entries = bundle::sample_bundle().entries;
        let record = &mut entries[0].record;
        record.sync_remote_id = Some(record.id.clone());
        record.id = "local-staged-id".into();
        record.name = "Edited from phone".into();
        let mut new = bundle::sample_bundle().entries.remove(0);
        new.record.id = "new-on-phone".into();
        entries.push(new);
        let remote = serde_json::json!({
            "teamService": {"token": "test-token"},
            "uiState": {"desktop-only": "settings"},
            "aiKeys": {"sample": "value"},
            "futureField": {"value": 2},
            "entries": [{
                "record": {"id": "synthetic-source", "name": "desktop name",
                           "forwards": [{"id": "forward-rule"}], "bookmarks": ["/example"]},
                "password": "old-password", "futureEntryField": [1, 2]
            }]
        });
        let merged = merge_connections(remote.clone(), entries).unwrap();
        for field in ["teamService", "uiState", "aiKeys", "futureField"] {
            assert_eq!(merged[field], remote[field]);
        }
        assert_eq!(merged["entries"][0]["record"]["id"], "synthetic-source");
        assert_eq!(merged["entries"][0]["record"]["name"], "Edited from phone");
        assert_eq!(merged["entries"][0]["password"], "synthetic-ssh-password");
        for field in ["forwards", "bookmarks"] {
            assert_eq!(
                merged["entries"][0]["record"][field],
                remote["entries"][0]["record"][field]
            );
        }
        assert_eq!(
            merged["entries"][0]["futureEntryField"],
            remote["entries"][0]["futureEntryField"]
        );
        assert_eq!(merged["entries"][1]["record"]["id"], "new-on-phone");
    }
}
