use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const RELEASES: &str = "https://github.com/hendyzone/dssh/releases/tag";

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

#[derive(Serialize)]
pub(crate) struct AndroidUpdate {
    version: String,
    url: String,
}

#[tauri::command]
pub(crate) async fn android_check_update(app: tauri::AppHandle) -> Option<AndroidUpdate> {
    let current = Version::parse(&app.package_info().version.to_string()).ok()?;
    let release = reqwest::Client::builder()
        .user_agent(concat!("dssh/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?
        .get("https://api.github.com/repos/hendyzone/dssh/releases/latest")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json::<GithubRelease>()
        .await
        .ok()?;
    let latest = Version::parse(release.tag_name.strip_prefix('v')?).ok()?;
    if release.draft
        || release.prerelease
        || !latest.pre.is_empty()
        || !latest.build.is_empty()
        || latest <= current
    {
        return None;
    }
    Some(AndroidUpdate {
        url: format!("{RELEASES}/v{latest}"),
        version: latest.to_string(),
    })
}
