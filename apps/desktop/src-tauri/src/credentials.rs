#[cfg(not(target_os = "android"))]
pub(crate) use keyring::{Entry, Error};

#[cfg(target_os = "android")]
mod android {
    use aes_gcm::{aead::Aead, Aes256Gcm, KeyInit, Nonce};
    use rand::{rngs::OsRng, RngCore};
    use std::{
        collections::BTreeMap,
        fs::{self, OpenOptions},
        io::{self, Write},
        os::unix::fs::OpenOptionsExt,
        path::{Path, PathBuf},
        sync::{Mutex, OnceLock},
    };

    type Credentials = BTreeMap<String, BTreeMap<String, String>>;

    static VAULT: OnceLock<Mutex<Vault>> = OnceLock::new();

    #[derive(Debug, thiserror::Error)]
    pub(crate) enum Error {
        #[error("Credential does not exist")]
        NoEntry,
        #[error("Credential storage unavailable")]
        Storage,
        #[error("Credential file I/O failed: {0}")]
        Io(#[from] io::Error),
    }

    pub(crate) fn initialize(app: &tauri::AppHandle) -> Result<(), Error> {
        use tauri::Manager;
        let directory = app.path().app_data_dir().map_err(|_| Error::Storage)?;
        fs::create_dir_all(&directory)?;
        // TODO: Wrap this key with Android Keystore. The fallback relies on the
        // app sandbox to protect the key stored beside the encrypted data.
        let key_path = directory.join("credential-key");
        let key = match fs::read(&key_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let mut key = vec![0; 32];
                OsRng.fill_bytes(&mut key);
                write_private(&key_path, &key)?;
                key
            }
            Err(error) => return Err(error.into()),
        };
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| Error::Storage)?;
        VAULT
            .set(Mutex::new(Vault { path: directory.join("credentials.enc"), cipher }))
            .map_err(|_| Error::Storage)
    }

    fn write_private(path: &Path, bytes: &[u8]) -> Result<(), Error> {
        let temporary = path.with_extension(format!("tmp-{:032x}", rand::random::<u128>()));
        let mut file = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&temporary)?;
        let result = (|| {
            file.write_all(bytes)?;
            file.sync_all()?;
            fs::rename(&temporary, path)
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        result.map_err(Into::into)
    }

    struct Vault {
        path: PathBuf,
        cipher: Aes256Gcm,
    }

    impl Vault {
        fn read(&self) -> Result<Credentials, Error> {
            let bytes = match fs::read(&self.path) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(BTreeMap::new()),
                Err(error) => return Err(error.into()),
            };
            if bytes.len() < 12 {
                return Err(Error::Storage);
            }
            let (nonce, ciphertext) = bytes.split_at(12);
            let plaintext = self.cipher.decrypt(Nonce::from_slice(nonce), ciphertext)
                .map_err(|_| Error::Storage)?;
            serde_json::from_slice(&plaintext).map_err(|_| Error::Storage)
        }

        fn write(&self, data: &Credentials) -> Result<(), Error> {
            let plaintext = serde_json::to_vec(data).map_err(|_| Error::Storage)?;
            let mut nonce = [0; 12];
            OsRng.fill_bytes(&mut nonce);
            let ciphertext = self.cipher.encrypt(Nonce::from_slice(&nonce), plaintext.as_ref())
                .map_err(|_| Error::Storage)?;
            let mut bytes = nonce.to_vec();
            bytes.extend(ciphertext);
            write_private(&self.path, &bytes)
        }
    }

    pub(crate) struct Entry<'a> {
        service: &'a str,
        account: &'a str,
    }

    impl<'a> Entry<'a> {
        pub(crate) fn new(service: &'a str, account: &'a str) -> Result<Self, Error> {
            Ok(Self { service, account })
        }

        fn access<T>(&self, action: impl FnOnce(&Vault, Credentials) -> Result<T, Error>) -> Result<T, Error> {
            let vault = VAULT.get().ok_or(Error::Storage)?.lock().map_err(|_| Error::Storage)?;
            action(&vault, vault.read()?)
        }

        pub(crate) fn get_password(&self) -> Result<String, Error> {
            self.access(|_, mut data| {
                data.get_mut(self.service).and_then(|accounts| accounts.remove(self.account))
                    .ok_or(Error::NoEntry)
            })
        }

        pub(crate) fn set_password(&self, value: &str) -> Result<(), Error> {
            self.access(|vault, mut data| {
                data.entry(self.service.to_owned()).or_default()
                    .insert(self.account.to_owned(), value.to_owned());
                vault.write(&data)
            })
        }

        pub(crate) fn delete_credential(&self) -> Result<(), Error> {
            self.access(|vault, mut data| {
                data.get_mut(self.service).and_then(|accounts| accounts.remove(self.account))
                    .ok_or(Error::NoEntry)?;
                vault.write(&data)
            })
        }
    }
}

#[cfg(target_os = "android")]
pub(crate) use android::{initialize, Entry, Error};
