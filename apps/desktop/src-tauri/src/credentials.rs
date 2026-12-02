#[cfg(not(target_os = "android"))]
pub(crate) use keyring::{Entry, Error};

#[cfg(any(target_os = "android", all(test, unix)))]
mod vault;

#[cfg(target_os = "android")]
mod android {
    pub(crate) use super::vault::Error;
    use super::vault::{Credentials, Vault};
    use jni::{
        objects::{JByteArray, JClass, JObject, JValue},
        JavaVM,
    };
    use std::{
        fs,
        sync::{Mutex, OnceLock},
    };

    static VAULT: OnceLock<Mutex<Vault>> = OnceLock::new();

    pub(crate) fn initialize(app: &tauri::AppHandle) -> Result<(), Error> {
        use tauri::Manager;
        let directory = app.path().app_data_dir().map_err(|_| Error::Storage)?;
        fs::create_dir_all(&directory)?;
        let vault = Vault::open(
            &directory,
            |data| keystore("encrypt", data),
            |data| keystore("decrypt", data),
        )?;
        VAULT.set(Mutex::new(vault)).map_err(|_| Error::Storage)
    }

    fn keystore(method: &str, bytes: &[u8]) -> Result<Vec<u8>, Error> {
        let context = ndk_context::android_context();
        // Tao retains the VM and a global application context for the process.
        let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }.map_err(|_| Error::Storage)?;
        let mut env = vm.attach_current_thread().map_err(|_| Error::Storage)?;
        let result = env.with_local_frame(8, |env| -> jni::errors::Result<Vec<u8>> {
            let raw_application: jni::sys::jobject = context.context().cast();
            // JObject is transparent over jobject. Borrow the process-wide global
            // reference without constructing an owned local reference to it.
            let application =
                unsafe { &*std::ptr::from_ref(&raw_application).cast::<JObject<'static>>() };
            let loader = env
                .call_method(
                    application,
                    "getClassLoader",
                    "()Ljava/lang/ClassLoader;",
                    &[],
                )?
                .l()?;
            let name = env.new_string("dev.dssh.app.CredentialKeystore")?;
            let class = env
                .call_method(
                    loader,
                    "loadClass",
                    "(Ljava/lang/String;)Ljava/lang/Class;",
                    &[JValue::Object(&name)],
                )?
                .l()?;
            let input = env.byte_array_from_slice(bytes)?;
            let output = env
                .call_static_method(
                    JClass::from(class),
                    method,
                    "([B)[B",
                    &[JValue::Object(&input)],
                )?
                .l()?;
            env.convert_byte_array(JByteArray::from(output))
        });
        if result.is_err() {
            let _ = env.exception_clear();
        }
        result.map_err(|_| Error::Storage)
    }

    pub(crate) struct Entry<'a> {
        service: &'a str,
        account: &'a str,
    }

    impl<'a> Entry<'a> {
        pub(crate) fn new(service: &'a str, account: &'a str) -> Result<Self, Error> {
            Ok(Self { service, account })
        }

        fn access<T>(
            &self,
            action: impl FnOnce(&Vault, Credentials) -> Result<T, Error>,
        ) -> Result<T, Error> {
            let vault = VAULT
                .get()
                .ok_or(Error::Storage)?
                .lock()
                .map_err(|_| Error::Storage)?;
            action(&vault, vault.read()?)
        }

        pub(crate) fn get_password(&self) -> Result<String, Error> {
            self.access(|_, mut data| {
                data.get_mut(self.service)
                    .and_then(|accounts| accounts.remove(self.account))
                    .ok_or(Error::NoEntry)
            })
        }

        pub(crate) fn set_password(&self, value: &str) -> Result<(), Error> {
            self.access(|vault, mut data| {
                data.entry(self.service.to_owned())
                    .or_default()
                    .insert(self.account.to_owned(), value.to_owned());
                vault.write(&data)
            })
        }

        pub(crate) fn delete_credential(&self) -> Result<(), Error> {
            self.access(|vault, mut data| {
                data.get_mut(self.service)
                    .and_then(|accounts| accounts.remove(self.account))
                    .ok_or(Error::NoEntry)?;
                vault.write(&data)
            })
        }
    }
}

#[cfg(target_os = "android")]
pub(crate) use android::{initialize, Entry, Error};
