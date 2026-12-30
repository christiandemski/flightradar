#!/usr/bin/env bash
# Baut Flugradar als signierte APK und als App Bundle für Google Play in Docker (kein Android Studio nötig).
#
#   bash build-app.sh      erzeugt build/flugradar.apk und build/flugradar.aab
#
# Beim ersten Lauf entsteht das Build-Image (JDK, Android-SDK, Gradle; docker/Dockerfile) und der Signaturschlüssel
# deploy/flugradar.keystore mit dem Passwort in deploy/flugradar.keystore.txt. Beides steht nicht in Git und gehört gesichert:
# Ohne den Schlüssel lässt sich die installierte App nicht aktualisieren, nur deinstallieren und neu einrichten.
# Vor jedem neuen Paket versionCode in app/build.gradle.kts um eins erhöhen, sonst nimmt Android es nicht als Update an.
set -euo pipefail
cd "$(dirname "$0")"

export MSYS_NO_PATHCONV=1   # Git Bash soll die Pfade im Container nicht umschreiben
DIR="$(pwd -W 2>/dev/null || pwd)"
IMG=flugradar-build
docker build -q -t $IMG docker >/dev/null   # beim ersten Lauf und nach Änderungen am Dockerfile dauert das etwas
# Downloads von Gradle und Robolectric (Testumgebung) liegen in eigenen Docker-Volumes, damit der zweite Lauf schnell geht
RUN=(docker run --rm -v "$DIR:/app" -v flugradar-gradle:/cache/gradle -v flugradar-m2:/root/.m2 -w /app $IMG)

if [ ! -f deploy/flugradar.keystore ]; then
  mkdir -p deploy
  PW="$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
  "${RUN[@]}" keytool -genkeypair -keystore deploy/flugradar.keystore -alias flugradar -keyalg RSA -keysize 2048 -validity 36500 \
    -storepass "$PW" -keypass "$PW" -dname "CN=Flugradar" >/dev/null
  printf 'Signaturschlüssel für Flugradar (Alias flugradar)\nPasswort: %s\n' "$PW" > deploy/flugradar.keystore.txt
  echo "Neuer Signaturschlüssel: deploy/flugradar.keystore, Passwort in deploy/flugradar.keystore.txt. Bitte sichern."
fi

"${RUN[@]}" gradle --no-daemon -q testReleaseUnitTest assembleRelease bundleRelease
mkdir -p build
cp app/build/outputs/apk/release/app-release.apk build/flugradar.apk
cp app/build/outputs/bundle/release/app-release.aab build/flugradar.aab
echo "Fertig: build/flugradar.apk (Handy), build/flugradar.aab (Google Play)"
