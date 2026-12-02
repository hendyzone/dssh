import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val appVersion = (JsonSlurper().parse(file("../../../tauri.conf.json")) as Map<*, *>)["version"] as String
val versionParts = Regex("""(0|[1-9][0-9]*)\.(0|[1-9][0-9]?)\.(0|[1-9][0-9]?)""").matchEntire(appVersion)
    ?: error("Android requires a major.minor.patch version with minor and patch below 100")
val (major, minor, patch) = versionParts.destructured
require((major.toIntOrNull() ?: -1) in 0..210_000) { "Android major version is out of range" }
val appVersionCode = major.toInt() * 10000L + minor.toLong() * 100 + patch.toLong()
require(appVersionCode in 1..2_100_000_000) { "Android versionCode is out of range" }

val signingVariables = listOf(
    "ANDROID_KEYSTORE_PATH", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASSWORD"
)
val releaseSigning = signingVariables.associateWith { providers.environmentVariable(it).orNull }
val missingSigningVariables = signingVariables.filter { releaseSigning[it].isNullOrEmpty() }

val requireReleaseSigning = tasks.register("requireReleaseSigning") {
    doLast {
        check(missingSigningVariables.isEmpty()) {
            "Android release signing requires: ${missingSigningVariables.joinToString()}"
        }
        check(file(releaseSigning.getValue("ANDROID_KEYSTORE_PATH")!!).isFile) {
            "Android release signing requires a keystore file at ANDROID_KEYSTORE_PATH"
        }
    }
}

tasks.matching { it.name.startsWith("pre") && it.name.endsWith("ReleaseBuild") }.configureEach {
    dependsOn(requireReleaseSigning)
}

android {
    compileSdk = 36
    ndkVersion = "28.2.13676358"
    namespace = "dev.dssh.app"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "dev.dssh.app"
        minSdk = 24
        targetSdk = 36
        versionCode = appVersionCode.toInt()
        versionName = appVersion
    }
    signingConfigs {
        if (missingSigningVariables.isEmpty()) {
            create("release") {
                storeFile = file(releaseSigning.getValue("ANDROID_KEYSTORE_PATH")!!)
                storePassword = releaseSigning.getValue("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = releaseSigning.getValue("ANDROID_KEY_ALIAS")
                keyPassword = releaseSigning.getValue("ANDROID_KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            signingConfig = signingConfigs.findByName("release")
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")