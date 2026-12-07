#!/usr/bin/env bash
set -euo pipefail

sudo apt-get update -qq
sudo apt-get install -y --no-install-recommends binutils xz-utils xvfb xauth
pnpm package:desktop

version=$(node -p "require('./apps/desktop/package.json').version")
deb="./apps/desktop/release/SuperWiki-${version}-amd64.deb"
test "$(dpkg-deb -f "$deb" Package)" = superwiki-desktop
test "$(dpkg-deb -f "$deb" Architecture)" = amd64
# electron-builder 将预发布版本中的连字符转换为 Debian 排序使用的波浪号。
deb_version=$(printf '%s' "$version" | tr '-' '~')
test "$(dpkg-deb -f "$deb" Version)" = "$deb_version"

sudo apt-get install -y --reinstall "$deb"
executable=$(realpath "$(command -v superwiki-desktop)")
test -x "$executable"
test -r /usr/share/applications/superwiki-desktop.desktop
SUPERWIKI_TEST_DESKTOP_EXECUTABLE="$executable" xvfb-run -a node --test tests/e2e/knowledge-folder.test.mjs
