package dev.dssh.app

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.annotation.Keep
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

private const val RELEASES = "https://github.com/hendyzone/dssh/releases/download"
private const val MAX_APK_BYTES = 512L * 1024 * 1024
private val RELEASE_VERSION = Regex("(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]?)\\.(0|[1-9][0-9]?)")

@Keep
@InvokeArg
class DownloadUpdateArgs {
    lateinit var version: String
}

@Keep
@TauriPlugin
class AndroidUpdatePlugin(private val activity: Activity) : Plugin(activity) {
    private val directory = File(activity.cacheDir, "android-updates")
    private val apk = File(directory, "update.apk")
    private val checksum = File(directory, "update.apk.sha256")
    private val cancelled = AtomicBoolean()
    private val lock = Any()

    @Volatile
    private var status = Status("idle")

    init {
        directory.deleteRecursively()
    }

    private data class Status(
        val state: String,
        val received: Long = 0,
        val total: Long = 0,
        val error: String? = null,
    ) {
        fun toJson() = JSObject().apply {
            put("state", state)
            put("received", received)
            put("total", total)
            error?.let { put("error", it) }
        }
    }

    @Command
    fun status(invoke: Invoke) = invoke.resolve(status.toJson())

    @Command
    fun download(invoke: Invoke) {
        val version = invoke.parseArgs(DownloadUpdateArgs::class.java).version
        if (!RELEASE_VERSION.matches(version)) {
            invoke.reject("更新版本无效")
            return
        }
        synchronized(lock) {
            if (status.state in setOf("downloading", "ready", "permission", "installer")) {
                invoke.reject("已有更新正在处理")
                return
            }
            cancelled.set(false)
            status = Status("downloading")
        }
        thread(name = "dssh-update") { stage(version) }
        invoke.resolve()
    }

    @Command
    fun cancel(invoke: Invoke) {
        synchronized(lock) {
            if (status.state == "downloading") cancelled.set(true)
            if (status.state in setOf("ready", "permission", "installer", "failed")) {
                directory.deleteRecursively()
                status = Status("idle")
            }
        }
        invoke.resolve(status.toJson())
    }

    @Command
    fun install(invoke: Invoke) = activity.runOnUiThread {
        synchronized(lock) {
            if (status.state !in setOf("ready", "permission", "installer")) {
                invoke.reject("请先下载并校验更新")
                return@runOnUiThread
            }
            if (!apk.isFile) {
                status = Status("failed", error = "安装包已被清理，请重新下载")
            } else if (!canInstall()) {
                status = Status("permission")
            } else {
                try {
                    val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", apk)
                    activity.startActivity(Intent(Intent.ACTION_VIEW).apply {
                        setDataAndType(uri, "application/vnd.android.package-archive")
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    })
                    status = Status("installer")
                } catch (_: RuntimeException) {
                    directory.deleteRecursively()
                    status = Status("failed", error = "无法打开系统安装器，请重试")
                }
            }
            invoke.resolve(status.toJson())
        }
    }

    @Command
    fun openSettings(invoke: Invoke) = activity.runOnUiThread {
        if (status.state != "permission" || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            invoke.reject("当前无需打开安装授权设置")
            return@runOnUiThread
        }
        try {
            activity.startActivity(Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.fromParts("package", activity.packageName, null),
            ))
            invoke.resolve()
        } catch (_: RuntimeException) {
            invoke.reject("无法打开系统设置，请在系统设置中允许 dssh 安装未知应用")
        }
    }

    private fun canInstall() =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

    private fun stage(version: String) {
        var result = Status("ready")
        try {
            if (!directory.mkdirs() && !directory.isDirectory) throw IOException("Cache unavailable")
            val base = "$RELEASES/v$version/dssh_${version}_android_arm64.apk"
            downloadFile("$base.sha256", checksum, 4096)
            val digest = downloadFile(base, apk, MAX_APK_BYTES) { received, total ->
                status = Status("downloading", received, total)
            }
            if (!matchesChecksum(checksum.readText(), digest)) {
                throw UpdateRejected("安装包 SHA-256 校验失败")
            }
            verifyPackage(version)
            checksum.delete()
        } catch (error: UpdateRejected) {
            result = Status("failed", error = error.message)
        } catch (_: Exception) {
            result = Status("failed", error = "下载更新失败，请重试")
        }
        synchronized(lock) {
            if (cancelled.get()) result = Status("idle")
            if (result.state != "ready") directory.deleteRecursively()
            status = result
        }
    }

    private fun downloadFile(
        url: String,
        file: File,
        limit: Long,
        progress: (Long, Long) -> Unit = { _, _ -> },
    ): ByteArray {
        val connection = URL(url).openConnection() as HttpURLConnection
        val digest = MessageDigest.getInstance("SHA-256")
        try {
            connection.connectTimeout = 10_000
            connection.readTimeout = 10_000
            connection.setRequestProperty("Accept-Encoding", "identity")
            if (cancelled.get() || connection.responseCode != HttpURLConnection.HTTP_OK) {
                throw IOException("Download unavailable")
            }
            val total = connection.contentLengthLong
            if (total > limit) throw IOException("Download too large")
            var received = 0L
            connection.inputStream.use { input ->
                file.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (!cancelled.get()) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        received += count
                        if (received > limit) throw IOException("Download too large")
                        output.write(buffer, 0, count)
                        digest.update(buffer, 0, count)
                        progress(received, total)
                    }
                }
            }
            if (cancelled.get() || received == 0L || (total >= 0 && received != total)) {
                throw IOException("Download incomplete")
            }
            return digest.digest()
        } finally {
            connection.disconnect()
        }
    }

    @Suppress("DEPRECATION")
    private fun verifyPackage(version: String) {
        val manager = activity.packageManager
        val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            PackageManager.GET_SIGNING_CERTIFICATES
        } else {
            PackageManager.GET_SIGNATURES
        }
        val candidate = manager.getPackageArchiveInfo(apk.absolutePath, flags)
            ?: throw UpdateRejected("无法读取安装包或其签名")
        val installed = manager.getPackageInfo(activity.packageName, flags)
        if (candidate.packageName != installed.packageName ||
            candidate.versionName != version || versionCode(candidate) <= versionCode(installed)
        ) {
            throw UpdateRejected("安装包的应用或版本不匹配")
        }
        if (!sameSigners(signerCertificates(installed), signerCertificates(candidate))) {
            throw UpdateRejected("安装包签名与当前应用不一致")
        }
    }

    @Suppress("DEPRECATION")
    private fun signerCertificates(info: PackageInfo): List<ByteArray> {
        val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.signingInfo?.apkContentsSigners
        } else {
            info.signatures
        }
        return signatures.orEmpty().map { it.toByteArray() }
    }

    @Suppress("DEPRECATION")
    private fun versionCode(info: PackageInfo) =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()

    private class UpdateRejected(message: String) : Exception(message)
}

internal fun matchesChecksum(sidecar: String, digest: ByteArray): Boolean {
    val expected = sidecar.trim().split(Regex("\\s+"), limit = 2).first()
    if (!expected.matches(Regex("[a-fA-F0-9]{64}"))) return false
    val actual = digest.joinToString("") { "%02x".format(it) }
    return actual.equals(expected, ignoreCase = true)
}

internal fun sameSigners(installed: List<ByteArray>, candidate: List<ByteArray>): Boolean {
    // Compare the complete current signer sets. Signers in a rotation history do not count.
    fun signerSet(certs: List<ByteArray>) = certs.map { it.toList() }.toSet()
    return installed.isNotEmpty() && signerSet(installed) == signerSet(candidate)
}
