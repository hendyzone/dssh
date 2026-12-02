use semver::Version;
use serde::{Deserialize, Serialize};
#[cfg(target_os = "android")]
use std::time::Duration;

#[cfg(target_os = "android")]
const LATEST_RELEASE: &str = "https://api.github.com/repos/hendyzone/dssh/releases/latest";

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    state: String,
}

#[derive(Serialize)]
pub(crate) struct AndroidUpdate {
    version: String,
}

#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) async fn android_check_update(app: tauri::AppHandle) -> Option<AndroidUpdate> {
    let release = reqwest::Client::builder()
        .user_agent(concat!("dssh/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?
        .get(LATEST_RELEASE)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json::<GithubRelease>()
        .await
        .ok()?;
    select_update(&app.package_info().version, release)
}

fn select_update(current: &Version, release: GithubRelease) -> Option<AndroidUpdate> {
    let latest = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
    if release.draft
        || release.prerelease
        || !latest.pre.is_empty()
        || !latest.build.is_empty()
        || &latest <= current
    {
        return None;
    }
    let apk = format!("dssh_{latest}_android_arm64.apk");
    let checksum = format!("{apk}.sha256");
    if ![apk, checksum].iter().all(|name| {
        release
            .assets
            .iter()
            .any(|asset| &asset.name == name && asset.state == "uploaded")
    }) {
        return None;
    }
    Some(AndroidUpdate {
        version: latest.to_string(),
    })
}

#[cfg(target_os = "android")]
pub(crate) fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;

    tauri::plugin::Builder::new("android-updates")
        .setup(|app, api| {
            let handle = api.register_android_plugin("dev.dssh.app", "AndroidUpdatePlugin")?;
            app.manage(handle);
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum UpdateAction {
    Download { version: String },
    Status,
    Cancel,
    Install,
    OpenSettings,
}

#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) async fn android_update_action(
    plugin: tauri::State<'_, tauri::plugin::PluginHandle<tauri::Wry>>,
    action: UpdateAction,
) -> Result<serde_json::Value, String> {
    let (command, args) = match action {
        UpdateAction::Download { version } => {
            ("download", serde_json::json!({ "version": version }))
        }
        UpdateAction::Status => ("status", serde_json::Value::Null),
        UpdateAction::Cancel => ("cancel", serde_json::Value::Null),
        UpdateAction::Install => ("install", serde_json::Value::Null),
        UpdateAction::OpenSettings => ("openSettings", serde_json::Value::Null),
    };
    plugin
        .run_mobile_plugin_async(command, args)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, names: &[&str]) -> GithubRelease {
        GithubRelease {
            tag_name: tag.into(),
            prerelease: false,
            draft: false,
            assets: names
                .iter()
                .map(|name| GithubAsset {
                    name: (*name).into(),
                    state: "uploaded".into(),
                })
                .collect(),
        }
    }

    const APK: &str = "dssh_1.10.0_android_arm64.apk";
    const HASH: &str = "dssh_1.10.0_android_arm64.apk.sha256";

    #[test]
    fn requires_a_newer_stable_version() {
        let select =
            |current: &str, release| select_update(&Version::parse(current).unwrap(), release);
        let names = [APK, HASH];
        assert_eq!(
            select("1.9.9", release("v1.10.0", &names)).unwrap().version,
            "1.10.0"
        );
        assert!(select("1.10.0", release("v1.10.0", &names)).is_none());
        assert!(select("1.11.0", release("v1.10.0", &names)).is_none());
        assert!(select("1.9.9", release("v1.10.0-rc.1", &[])).is_none());
        assert!(select("1.9.9", release("v1.10.0+build", &[])).is_none());
        assert!(select(
            "1.9.9",
            GithubRelease {
                draft: true,
                ..release("v1.10.0", &names)
            }
        )
        .is_none());
    }

    #[test]
    fn requires_the_uploaded_arm64_apk_and_its_checksum() {
        let current = Version::new(1, 9, 9);
        for names in [
            &[APK][..],
            &[HASH],
            &["dssh_1.10.0_android_x86_64.apk", HASH],
        ] {
            assert!(select_update(&current, release("v1.10.0", names)).is_none());
        }
        let mut incomplete = release("v1.10.0", &[APK, HASH]);
        incomplete.assets[1].state = "new".into();
        assert!(select_update(&current, incomplete).is_none());
    }
}
