#!/usr/bin/env bash
# Überträgt den letzten Commit auf den Webspace und startet die App dort neu. Einstellungen: deploy.env (Vorlage: deploy.env.example).
# data/ auf dem Server (Bildschirme, Statistik) bleibt unberührt. Im Projekt gelöschte Dateien bleiben auf dem Server liegen.
set -euo pipefail
cd "$(dirname "$0")"

[ -f deploy.env ] || { echo "deploy.env fehlt. Vorlage kopieren: cp deploy.env.example deploy.env"; exit 1; }
. ./deploy.env
: "${DEPLOY_HOST:?DEPLOY_HOST fehlt in deploy.env}" "${DEPLOY_PATH:?DEPLOY_PATH fehlt in deploy.env}"

[ -z "$(git status --porcelain -- server public package.json)" ] || echo "Hinweis: Es gibt Änderungen ohne Commit, sie werden nicht übertragen."
REV="$(git rev-parse --short HEAD)"
echo "Übertrage $REV nach $DEPLOY_PATH …"
git archive --format=tar HEAD server public package.json | "${DEPLOY_SSH:-ssh}" "$DEPLOY_HOST" "umask 027 && mkdir -p '$DEPLOY_PATH' '$DEPLOY_PATH/../tmp' && tar -x -C '$DEPLOY_PATH' && touch '$DEPLOY_PATH/../tmp/restart.txt'"
echo "Fertig: $REV ist übertragen."
