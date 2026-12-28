import java.net.URI
import java.security.MessageDigest
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
}

// The yt-dlp that ships inside the app. The app updates its own copy later, so
// this only matters for the first run. Take both values from a yt-dlp release.
val ytdlpVersion = "2026.12.12"
val ytdlpSha256 = "64dc23fcd1838b1c085d20b4e60c63add7d8847f93348f58f28dc91ddf9a07cf"

// The youtubedl-android library brings an old yt-dlp in res/raw. A resource of
// the app with the same name replaces it.
abstract class BundleYtdlp : DefaultTask() {
    @get:Input abstract val version: Property<String>
    @get:Input abstract val sha256: Property<String>
    @get:OutputDirectory abstract val resources: DirectoryProperty

    @TaskAction
    fun run() {
        val url = "https://github.com/yt-dlp/yt-dlp/releases/download/${version.get()}/yt-dlp"
        val bytes = URI(url).toURL().openStream().use { it.readBytes() }
        val actual = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        check(actual == sha256.get()) { "yt-dlp ${version.get()} has checksum $actual, not ${sha256.get()}" }
        val file = resources.get().file("raw/ytdlp").asFile
        file.parentFile.mkdirs()
        file.writeBytes(bytes)
    }
}

val bundleYtdlp = tasks.register<BundleYtdlp>("bundleYtdlp") {
    version.set(ytdlpVersion)
    sha256.set(ytdlpSha256)
}

// Android only installs an update signed with the same key, so keep the key.
val signing = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

// The eSound website, whose server keeps the accounts.
val website = "https://music.imbex.xyz"

// The tests run the website on the computer that runs the emulator.
val testWebsite = "http://localhost:3123"

// -PemulatorRelease makes a release build that runs on an emulator, for tests.
val emulatorRelease = providers.gradleProperty("emulatorRelease").isPresent

android {
    namespace = "xyz.imbex.esound"
    compileSdk = 36

    defaultConfig {
        applicationId = "xyz.imbex.esound"
        minSdk = 26
        targetSdk = 36
        versionCode = 10
        versionName = "3.4"
        testInstrumentationRunner = "xyz.imbex.esound.TestRunner"
        buildConfigField("String", "YTDLP_VERSION", "\"$ytdlpVersion\"")
        buildConfigField("String", "WEBSITE", "\"$website\"")
        buildConfigField("String", "TEST_WEBSITE", "\"$testWebsite\"")
        manifestPlaceholders["cleartext"] = false
    }

    signingConfigs {
        if (signing.containsKey("storeFile")) create("release") {
            storeFile = rootProject.file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["cleartext"] = true
            // Emulators run on x86_64
            ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        }
        release {
            if (emulatorRelease) {
                buildConfigField("String", "WEBSITE", "\"$testWebsite\"")
                manifestPlaceholders["cleartext"] = true
            }
            ndk { abiFilters += if (emulatorRelease) listOf("x86_64") else listOf("arm64-v8a", "armeabi-v7a") }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName(if (emulatorRelease) "debug" else "release")
        }
    }

    // yt-dlp runs Python as a separate program, which Android only allows from
    // the folder it unpacks native libraries to.
    packaging { jniLibs { useLegacyPackaging = true } }

    buildFeatures {
        buildConfig = true
        compose = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

androidComponents {
    onVariants { it.sources.res?.addGeneratedSourceDirectory(bundleYtdlp, BundleYtdlp::resources) }
}

dependencies {
    implementation(libs.activity.compose)
    implementation(libs.core)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.icons)
    implementation(libs.coil.compose)
    implementation(libs.coil.network)
    implementation(libs.coroutines)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.session)
    implementation(libs.media3.datasource)
    implementation(libs.media3.okhttp)
    implementation(libs.okhttp)
    implementation(libs.youtubedl)
    testImplementation(libs.junit)
    testImplementation(libs.json)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.uiautomator)
    androidTestImplementation(libs.mockwebserver)
}
