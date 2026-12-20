#!/usr/bin/env bash
# Windows 설치 파일(dist/KakaoChannelBoard-Setup-<버전>.exe)을 만든다.
#
# 필요한 것: node, npm, makensis(NSIS 3). 리눅스·맥에서도 만들 수 있다.
# Windows 용 Electron 은 처음 한 번 내려받아 .build/ 에 둔다.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ELECTRON_VERSION="$(node -p "require('$ROOT/app/package.json').devDependencies.electron")"
VERSION="$(node -p "require('$ROOT/package.json').version")"
BUILD="$ROOT/.build"
STAGE="$BUILD/stage"
OUT="$ROOT/dist/KakaoChannelBoard-Setup-$VERSION.exe"

command -v makensis >/dev/null || { echo "makensis(NSIS)가 필요합니다." >&2; exit 1; }

# 1) Windows 용 Electron 실행 파일
WIN="${ELECTRON_WIN_DIST:-$BUILD/electron-win/node_modules/electron/dist}"
if [ ! -f "$WIN/electron.exe" ]; then
  mkdir -p "$BUILD/electron-win"
  (cd "$BUILD/electron-win" && npm init -y >/dev/null \
    && npm_config_platform=win32 npm_config_arch=x64 npm install --no-audit --no-fund "electron@$ELECTRON_VERSION" \
    && npm_config_platform=win32 npm_config_arch=x64 node node_modules/electron/install.js)
fi
[ "$(cat "$WIN/version")" = "$ELECTRON_VERSION" ] || { echo "Electron 버전이 다릅니다: $(cat "$WIN/version") (필요: $ELECTRON_VERSION)" >&2; exit 1; }

# 2) 설치될 폴더 모양 그대로 모은다
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R "$WIN/." "$STAGE/"
mv "$STAGE/electron.exe" "$STAGE/KakaoChannelBoard.exe"
rm -f "$STAGE/resources/default_app.asar"
# 화면 언어는 한국어와 영어만 남긴다.
find "$STAGE/locales" -name '*.pak' ! -name 'ko.pak' ! -name 'en-US.pak' -delete

APP="$STAGE/resources/app"
mkdir -p "$APP/app/renderer" "$APP/src/client"
cp "$ROOT/app/main.js" "$ROOT/app/driver.js" "$ROOT/app/views.js" "$ROOT/app/preload.cjs" "$ROOT/app/icon.png" "$APP/app/"
cp "$ROOT/app/renderer/"* "$APP/app/renderer/"
# 앱이 쓰는 파일만 넣는다. 명령줄 도구, 현황판 서버, 업로드 코드는 넣지 않는다.
for f in analysis chaturl collect config dashboard db inpage session stats store timeparse; do
  cp "$ROOT/src/$f.js" "$APP/src/"
done
cp "$ROOT/src/client/"* "$APP/src/client/"
node -e "
  const fs = require('fs');
  fs.writeFileSync('$APP/package.json', JSON.stringify({ name: 'kakao-channel-board', productName: 'KakaoChannelBoard', version: '$VERSION', private: true, type: 'module', main: 'app/main.js' }, null, 2) + '\n');
"

# 3) 제거할 때 지울 파일 목록(설치한 파일만 지우기 위해)
LIST="$BUILD/uninstall-files.nsh"
(cd "$STAGE" && {
  find . -type f | sed 's|^\./||' | sort | while IFS= read -r f; do printf 'Delete "$INSTDIR\\%s"\n' "${f//\//\\}"; done
  find . -mindepth 1 -type d | sed 's|^\./||' | sort -r | while IFS= read -r d; do printf 'RMDir "$INSTDIR\\%s"\n' "${d//\//\\}"; done
}) > "$LIST"

# 4) 설치 파일
mkdir -p "$ROOT/dist"
(cd "$ROOT/installer" && makensis -V2 -INPUTCHARSET UTF8 -DVERSION="$VERSION" -DSTAGE="$STAGE" -DOUT="$OUT" -DFILELIST="$LIST" setup.nsi)

ls -l "$OUT"
sha256sum "$OUT"
