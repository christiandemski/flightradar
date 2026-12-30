plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Signaturschlüssel deploy/flugradar.keystore, das Passwort steht daneben in deploy/flugradar.keystore.txt (beides nicht in Git)
val keystore = rootProject.file("deploy/flugradar.keystore")
val keystorePassword = rootProject.file("deploy/flugradar.keystore.txt").takeIf { it.exists() }?.readLines()
    ?.firstNotNullOfOrNull { Regex("^Passwort[^:]*: (.+)").find(it)?.groupValues?.get(1)?.trim() }

android {
    namespace = "de.codekorb.flugradar"
    compileSdk = 36

    defaultConfig {
        applicationId = "de.codekorb.flugradar"
        minSdk = 30
        targetSdk = 36
        versionCode = 3 // vor jedem neuen Paket um eins erhöhen, sonst nimmt Android es nicht als Update an
        versionName = "3"
    }
    signingConfigs {
        if (keystore.exists() && keystorePassword != null) create("release") {
            storeFile = keystore; storePassword = keystorePassword
            keyAlias = "flugradar"; keyPassword = keystorePassword
        }
    }
    buildTypes {
        release { signingConfig = signingConfigs.findByName("release") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all { it.maxParallelForks = 3 }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.car.app:app:1.7.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
    testImplementation("androidx.car.app:app-testing:1.7.0")
}
