plugins {
    alias(libs.plugins.android.application)
}

// Release signing comes from the environment (GitHub Actions secrets), never from the repository.
// Without it the release build comes out unsigned, which is fine for checking that it builds.
val releaseKeystore: String? = System.getenv("VIDEOCAT_ANDROID_KEYSTORE")?.takeIf { it.isNotBlank() }

android {
    namespace = "app.videocat.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.videocat.android"
        minSdk = 26
        targetSdk = 36
        // versionCode goes up by one with every published build; Play and Android refuse a lower one.
        versionCode = 10
        versionName = "1.3.0"
        // Only to try the update locally: a build that pretends to be an older version.
        (findProperty("videocatVersionCode") as String?)?.let { versionCode = it.toInt() }
        (findProperty("videocatVersionName") as String?)?.let { versionName = it }

        // Updates from GitHub Releases for the APK installed by hand. The "play" build turns them
        // off: Play updates its own copy and forbids apps that install updates themselves.
        buildConfigField("boolean", "SELF_UPDATE", "true")
        buildConfigField("String", "UPDATES_URL", "\"https://api.github.com/repos/reiterstahl/videocat/releases?per_page=30\"")
        buildConfigField("String", "UPDATES_ASSET_PREFIX", "\"https://github.com/reiterstahl/videocat/releases/download/android-v\"")
        // The FFmpeg decoder ships native code: phones (ARM) and x86_64 emulators and Chromebooks.
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storePassword = System.getenv("VIDEOCAT_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("VIDEOCAT_ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("VIDEOCAT_ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
        // For Google Play: the release build without the updates from GitHub and their two
        // permissions (installing apps, starting with the phone), which src/play/AndroidManifest.xml
        // removes. Same package and signing key as the APK on GitHub Releases: one app for Android.
        create("play") {
            initWith(getByName("release"))
            buildConfigField("boolean", "SELF_UPDATE", "false")
            matchingFallbacks += listOf("release")
        }
        debug {
            // Installs next to the release build instead of replacing it.
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
            // A local copy of the release list to try the update with (see ANDROID_APP_PLAN.es.md).
            (findProperty("videocatUpdatesTest") as String?)?.let { base ->
                buildConfigField("String", "UPDATES_URL", "\"$base/releases.json\"")
                buildConfigField("String", "UPDATES_ASSET_PREFIX", "\"$base/\"")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        buildConfig = true
    }

    // No Google-encrypted dependency list in the APK: it means nothing to anyone else and F-Droid refuses it.
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        // Versions go up on purpose (a release at least two weeks old), not when lint sees a newer one.
        // targetSdk stays on what Google Play asks for until the app is tested on the next one.
        disable += setOf("AndroidGradlePluginVersion", "GradleDependency", "NewerVersionAvailable", "OldTargetApi")
    }
}

dependencies {
    implementation(libs.androidx.activity)
    implementation(libs.androidx.core)
    implementation(libs.androidx.splashscreen)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.ui)
    implementation(libs.media3.session)
    implementation(libs.media3.ffmpeg)
    implementation(libs.androidx.biometric)

    testImplementation(libs.junit)
    // org.json is part of Android; on the JVM the unit tests need the real one.
    testImplementation(libs.json)
}
