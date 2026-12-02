use super::*;
use anyhow::{anyhow, ensure, Result};
use std::time::Duration;

#[tokio::test]
#[ignore = "writes and deletes a temporary file in an explicitly configured GitHub test repository"]
async fn real_github_roundtrip() -> Result<()> {
    let Ok(repository) = std::env::var("DSSH_SYNC_TEST_REPO") else {
        eprintln!("Skipping real GitHub sync: DSSH_SYNC_TEST_REPO is missing or invalid");
        return Ok(());
    };
    let Ok(token) = std::env::var("DSSH_SYNC_TEST_TOKEN") else {
        eprintln!("Skipping real GitHub sync: DSSH_SYNC_TEST_TOKEN is missing or invalid");
        return Ok(());
    };
    if repository.trim().is_empty() || token.trim().is_empty() {
        eprintln!("Skipping real GitHub sync: test repository or token is empty");
        return Ok(());
    }

    let (owner, name) = validate_repository(repository.trim())?;
    let file = format!("dssh-sync-test-{:032x}.json.enc", rand::random::<u128>());
    let url = format!("{GITHUB_API}/repos/{owner}/{name}/contents/{file}");
    // Always use real HTTPS here, even if the binary was compiled with a mock endpoint.
    let client = Client::builder()
        .user_agent("dssh-sync-integration-test")
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    ensure!(
        get_contents_at(&client, &url, &token).await?.is_none(),
        "Temporary test file already exists"
    );

    let payload = bundle::sample_bundle();
    let password = format!("{:032x}", rand::random::<u128>());
    let first_bytes = encrypt_bundle(&payload, &password)?;
    let second_bytes = encrypt_bundle(&payload, &password)?;
    let result = async {
        let old_sha = put_contents_at(&client, &url, &token, None, &first_bytes).await?;
        let downloaded = get_contents_at(&client, &url, &token)
            .await?
            .ok_or_else(|| anyhow!("Test upload is missing"))?;
        ensure!(
            downloaded.sha == old_sha,
            "GET did not return the uploaded SHA"
        );
        let restored = decrypt_bundle(&downloaded.encrypted()?, &password)?;
        ensure!(
            serde_json::to_value(&restored)? == serde_json::to_value(&payload)?,
            "Decrypted GitHub backup did not match the test payload"
        );

        let current_sha =
            put_contents_at(&client, &url, &token, Some(&old_sha), &second_bytes).await?;
        ensure!(
            current_sha != old_sha,
            "Test update did not advance the SHA"
        );
        let stale_write =
            put_contents_at(&client, &url, &token, Some(&old_sha), &first_bytes).await;
        ensure!(
            matches!(stale_write, Err(ref reason) if reason.to_string() == REMOTE_CHANGED),
            "GitHub did not reject the stale SHA as a remote change"
        );
        let latest = get_contents_at(&client, &url, &token)
            .await?
            .ok_or_else(|| anyhow!("Test update is missing after rejected upload"))?;
        ensure!(
            latest.sha == current_sha && latest.encrypted()? == second_bytes,
            "The stale write changed the remote file"
        );
        Ok::<_, anyhow::Error>(())
    }
    .await;

    // Attempt cleanup even when an assertion or the response to a write failed.
    let cleanup = async {
        if let Some(current) = get_contents_at(&client, &url, &token).await? {
            let bytes = current.encrypted()?;
            ensure!(
                bytes == first_bytes || bytes == second_bytes,
                "Temporary file contents were replaced"
            );
            let response = client
                .delete(&url)
                .bearer_auth(&token)
                .header("Accept", "application/vnd.github+json")
                .json(&serde_json::json!({
                    "message": "Remove temporary dssh sync test file",
                    "sha": current.sha,
                }))
                .send()
                .await?;
            if !response.status().is_success() {
                return Err(report_failure(response).await.into());
            }
            ensure!(
                get_contents_at(&client, &url, &token).await?.is_none(),
                "Temporary file is still present after DELETE"
            );
        }
        Ok::<_, anyhow::Error>(())
    }
    .await;

    if let Err(reason) = cleanup {
        anyhow::bail!("Cleanup failed for {file}: {reason:#}. Roundtrip result: {result:?}");
    }
    result
}
