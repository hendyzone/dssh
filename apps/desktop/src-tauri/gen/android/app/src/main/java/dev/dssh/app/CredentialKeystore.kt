package dev.dssh.app

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import androidx.annotation.Keep
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Keep
object CredentialKeystore {
    private const val alias = "dssh.credentials.v1"
    private const val nonceSize = 12

    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (store.containsAlias(alias)) {
            return store.getKey(alias, null) as SecretKey
        }
        check(create) { "Android credential key is unavailable" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(
                KeyGenParameterSpec.Builder(
                    alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setKeySize(256)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .build()
            )
            generateKey()
        }
    }

    @JvmStatic
    fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        check(cipher.iv.size == nonceSize)
        return cipher.iv + cipher.doFinal(plaintext)
    }

    @JvmStatic
    fun decrypt(data: ByteArray): ByteArray {
        require(data.size >= nonceSize + 16)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val nonce = GCMParameterSpec(128, data, 0, nonceSize)
        cipher.init(Cipher.DECRYPT_MODE, key(create = false), nonce)
        return cipher.doFinal(data, nonceSize, data.size - nonceSize)
    }
}
