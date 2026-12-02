use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
#[cfg(any(not(target_os = "android"), test))]
use rand::Rng;
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::{ZeroizeOnDrop, Zeroizing};

const VERSION: u8 = 1;
#[cfg(any(target_os = "android", test))]
const MAX_AGE_SECONDS: u64 = 10 * 60;
// Fits a QR code in byte mode with medium error correction.
const MAX_CODE_BYTES: usize = 2300;
#[cfg(any(target_os = "android", test))]
const DAMAGED: &str = "导入码损坏或版本不受支持";

#[derive(Serialize, Deserialize, ZeroizeOnDrop)]
pub(super) struct PairingConfig {
    pub repository: String,
    pub pat: String,
    pub password: String,
    created_at: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    v: u8,
    salt: String,
    nonce: String,
    data: String,
}

#[cfg(any(not(target_os = "android"), test))]
#[derive(Serialize, ZeroizeOnDrop)]
pub struct PairingCode {
    text: String,
    pin: String,
}

fn now() -> Result<u64, SyncError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|_| error("设备时间无效"))
}

fn cipher(pin: &str, salt: &[u8]) -> Result<Aes256Gcm, SyncError> {
    // v1: Argon2id v1.3, 128 MiB, 4 passes, 1 lane, 32-byte output.
    // At 0.42 s per guess (measured on the build host), 1,000,000 sequential
    // guesses take about 4.9 days.
    // Parallel guesses each need 128 MiB; a faster machine or more parallelism
    // lowers elapsed time. The ten-minute TTL is enforced by the importer.
    let params =
        argon2::Params::new(128 * 1024, 4, 1, Some(32)).map_err(|_| error("导入码密钥参数无效"))?;
    let mut key = Zeroizing::new([0_u8; 32]);
    Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
        .hash_password_into(pin.as_bytes(), salt, key.as_mut())
        .map_err(|_| error("无法生成导入码密钥"))?;
    Ok(Aes256Gcm::new_from_slice(key.as_ref()).expect("32-byte AES-256 key"))
}

#[cfg(any(not(target_os = "android"), test))]
fn encode(config: &PairingConfig) -> Result<PairingCode, SyncError> {
    let mut rng = OsRng;
    let pin = Zeroizing::new(format!("{:06}", rng.gen_range(0..1_000_000)));
    let mut salt = [0_u8; 16];
    rng.fill_bytes(&mut salt);
    let mut nonce = [0_u8; 12];
    rng.fill_bytes(&mut nonce);
    let plain = Zeroizing::new(serde_json::to_vec(config).map_err(|_| error("无法读取同步配置"))?);
    let encrypted = cipher(&pin, &salt)?
        .encrypt(Nonce::from_slice(&nonce), plain.as_slice())
        .map_err(|_| error("无法加密导入码"))?;
    let text = serde_json::to_string(&Envelope {
        v: VERSION,
        salt: URL_SAFE_NO_PAD.encode(salt),
        nonce: URL_SAFE_NO_PAD.encode(nonce),
        data: URL_SAFE_NO_PAD.encode(encrypted),
    })
    .map_err(|_| error("无法生成导入码"))?;
    if text.len() > MAX_CODE_BYTES {
        return Err(error("同步配置超过二维码容量"));
    }
    Ok(PairingCode {
        text,
        pin: pin.to_string(),
    })
}

#[cfg(any(target_os = "android", test))]
fn decode(text: &str, pin: &str, current_time: u64) -> Result<PairingConfig, SyncError> {
    if pin.len() != 6 || !pin.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(error("请输入 6 位数字校验码"));
    }
    if text.len() > MAX_CODE_BYTES {
        return Err(error(DAMAGED));
    }
    let envelope: Envelope = serde_json::from_str(text).map_err(|_| error(DAMAGED))?;
    let decode_field = |field: &str| URL_SAFE_NO_PAD.decode(field).map_err(|_| error(DAMAGED));
    let salt = decode_field(&envelope.salt)?;
    let nonce = decode_field(&envelope.nonce)?;
    let encrypted = decode_field(&envelope.data)?;
    if envelope.v != VERSION || salt.len() != 16 || nonce.len() != 12 || encrypted.len() < 16 {
        return Err(error(DAMAGED));
    }
    let plain = Zeroizing::new(
        cipher(pin, &salt)?
            .decrypt(Nonce::from_slice(&nonce), encrypted.as_slice())
            .map_err(|_| error("校验码错误，或导入码已损坏"))?,
    );
    let config: PairingConfig = serde_json::from_slice(&plain).map_err(|_| error(DAMAGED))?;
    // Small clock skew is allowed. A far future time cannot prolong validity.
    if config.created_at > current_time.saturating_add(60) {
        return Err(error("导入码生成时间超前，请检查两端时间"));
    }
    if current_time.saturating_sub(config.created_at) > MAX_AGE_SECONDS {
        return Err(error("导入码已过期，请在桌面重新生成"));
    }
    validate_repository(&config.repository)?;
    if config.pat.is_empty() || config.password.is_empty() {
        return Err(error(DAMAGED));
    }
    Ok(config)
}

#[cfg(target_os = "android")]
pub(super) async fn open(text: String, pin: String) -> Result<PairingConfig, SyncError> {
    let pin = Zeroizing::new(pin);
    tauri::async_runtime::spawn_blocking(move || decode(text.trim(), &pin, now()?))
        .await
        .map_err(|_| error("无法解密导入码"))?
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub fn sync_pairing_ready() -> (bool, bool) {
    (
        keyring_value(PAT_ACCOUNT).is_some(),
        keyring_value(PASSWORD_ACCOUNT).is_some(),
    )
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn sync_pairing_code(
    repository: String,
    pat: Option<String>,
    password: Option<String>,
) -> Result<PairingCode, SyncError> {
    validate_repository(&repository)?;
    let _guard = SYNC_LOCK.lock().await;
    let config = PairingConfig {
        repository,
        pat: resolve_secret(pat, PAT_ACCOUNT, "GitHub PAT")?,
        password: resolve_secret(password, PASSWORD_ACCOUNT, "同步密码")?,
        created_at: now()?,
    };
    tauri::async_runtime::spawn_blocking(move || encode(&config))
        .await
        .map_err(|_| error("无法生成导入码"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pairing_roundtrip_rejects_wrong_pin_expiry_and_tampering() {
        let config = PairingConfig {
            repository: "example/sync".into(),
            pat: "synthetic-token".into(),
            password: "synthetic-passphrase".into(),
            created_at: 1_000,
        };
        let code = encode(&config).unwrap();
        assert_eq!(code.pin.len(), 6);
        assert!(!code.text.contains("synthetic"));
        let restored = decode(&code.text, &code.pin, 1_600).unwrap();
        assert_eq!(restored.repository, config.repository);
        assert_eq!(restored.pat, config.pat);
        assert_eq!(restored.password, config.password);
        let different_pin = if code.pin == "000000" {
            "000001"
        } else {
            "000000"
        };
        assert!(decode(&code.text, different_pin, 1_000)
            .err()
            .unwrap()
            .to_string()
            .contains("校验码错误"));
        assert!(decode(&code.text, &code.pin, 1_601)
            .err()
            .unwrap()
            .to_string()
            .contains("已过期"));

        let mut envelope: Envelope = serde_json::from_str(&code.text).unwrap();
        let mut ciphertext = URL_SAFE_NO_PAD.decode(envelope.data).unwrap();
        ciphertext[0] ^= 1;
        envelope.data = URL_SAFE_NO_PAD.encode(ciphertext);
        assert!(decode(&serde_json::to_string(&envelope).unwrap(), &code.pin, 1_000).is_err());
        assert_eq!(
            decode("bad", &code.pin, 1_000).err().unwrap().to_string(),
            DAMAGED
        );
    }
}
