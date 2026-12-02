use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};

pub(super) type Credentials = BTreeMap<String, BTreeMap<String, String>>;
type Crypt = fn(&[u8]) -> Result<Vec<u8>, Error>;

#[derive(Debug, thiserror::Error)]
pub(crate) enum Error {
    #[cfg(target_os = "android")]
    #[error("Credential does not exist")]
    NoEntry,
    #[error("Credential storage unavailable")]
    Storage,
    #[error("Credential file I/O failed: {0}")]
    Io(#[from] io::Error),
}

pub(super) struct Vault {
    path: PathBuf,
    encrypt: Crypt,
    decrypt: Crypt,
}

impl Vault {
    pub(super) fn open(directory: &Path, encrypt: Crypt, decrypt: Crypt) -> Result<Self, Error> {
        let vault = Self {
            path: directory.join("credentials-keystore.enc"),
            encrypt,
            decrypt,
        };
        let legacy_key = directory.join("credential-key");
        let legacy_data = directory.join("credentials.enc");

        if vault.path.try_exists()? {
            // A prior launch may have stopped between committing the new vault and cleanup.
            vault.read()?;
        } else if legacy_data.try_exists()? {
            let key = fs::read(&legacy_key)?;
            let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| Error::Storage)?;
            let bytes = fs::read(&legacy_data)?;
            if bytes.len() < 12 {
                return Err(Error::Storage);
            }
            let (nonce, ciphertext) = bytes.split_at(12);
            let plaintext = cipher
                .decrypt(Nonce::from_slice(nonce), ciphertext)
                .map_err(|_| Error::Storage)?;
            let data = decode(&plaintext)?;
            vault.write(&data)?;
        }

        // Make the new file durable before removing either part of the old vault.
        File::open(directory)?.sync_all()?;
        for path in [legacy_data, legacy_key] {
            match fs::remove_file(path) {
                Ok(()) => (),
                Err(error) if error.kind() == io::ErrorKind::NotFound => (),
                Err(error) => return Err(error.into()),
            }
        }
        File::open(directory)?.sync_all()?;
        Ok(vault)
    }

    pub(super) fn read(&self) -> Result<Credentials, Error> {
        match fs::read(&self.path) {
            Ok(bytes) => decode(&(self.decrypt)(&bytes)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(error.into()),
        }
    }

    pub(super) fn write(&self, data: &Credentials) -> Result<(), Error> {
        let plaintext = serde_json::to_vec(data).map_err(|_| Error::Storage)?;
        let bytes = (self.encrypt)(&plaintext)?;
        let temporary = self
            .path
            .with_extension(format!("tmp-{:032x}", rand::random::<u128>()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)?;
        let result = (|| {
            file.write_all(&bytes)?;
            file.sync_all()?;
            fs::rename(&temporary, &self.path)?;
            File::open(
                self.path
                    .parent()
                    .ok_or_else(|| io::Error::other("Missing vault directory"))?,
            )?
            .sync_all()
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result.map_err(Into::into)
    }
}

fn decode(plaintext: &[u8]) -> Result<Credentials, Error> {
    serde_json::from_slice(plaintext).map_err(|_| Error::Storage)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_migration_preserves_credentials_and_removes_old_key_only_on_success() {
        let directory =
            std::env::temp_dir().join(format!("dssh-vault-{:032x}", rand::random::<u128>()));
        fs::create_dir(&directory).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(directory.clone());
        let key = [31; 32];
        let nonce = [22; 12];
        let data = br#"{"ssh":{"server":"example-secret"}}"#;
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let mut bytes = nonce.to_vec();
        bytes.extend(
            cipher
                .encrypt(Nonce::from_slice(&nonce), data.as_slice())
                .unwrap(),
        );
        fs::write(directory.join("credential-key"), key).unwrap();
        fs::write(directory.join("credentials.enc"), &bytes).unwrap();

        let identity: Crypt = |data| Ok(data.to_vec());
        let unavailable: Crypt = |_| Err(Error::Storage);
        assert!(Vault::open(&directory, unavailable, identity).is_err());
        assert_eq!(fs::read(directory.join("credential-key")).unwrap(), key);
        assert_eq!(fs::read(directory.join("credentials.enc")).unwrap(), bytes);

        let vault = Vault::open(&directory, identity, identity).unwrap();
        assert_eq!(vault.read().unwrap(), decode(data).unwrap());
        assert!(!directory.join("credential-key").exists());
        assert!(!directory.join("credentials.enc").exists());
        let reopened = Vault::open(&directory, identity, identity).unwrap();
        assert_eq!(reopened.read().unwrap(), decode(data).unwrap());
    }
}
