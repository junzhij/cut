#!/usr/bin/env bash
# Publishes the installers in a directory as a GitHub release.
# Usage: VERSION= TAG= PRERELEASE= SIGNING= publish-release.sh <assets-dir>
set -euo pipefail

cd "$1"
assets=()
for ext in dmg zip; do
  file="Cut-$VERSION-mac-arm64.$ext"
  if [ ! -s "$file" ]; then
    echo "::error::Missing installer: $file"
    exit 1
  fi
  assets+=("$file")
done
sha256sum "${assets[@]}" | tee SHA256SUMS.txt

notes="$(mktemp)"
{
  cat <<NOTES
## 下载

下载 \`Cut-$VERSION-mac-arm64.dmg\`。需要 Apple 芯片（M 系列）的 Mac 和 macOS 13 或更高版本。

从 0.4.0 起不再提供 Intel Mac 安装包。Intel Mac 可以继续使用 [0.3.1](https://github.com/$GITHUB_REPOSITORY/releases/tag/desktop-v0.3.1)。

打开 DMG，把 Cut 拖进「应用程序」。渲染视频还需要本机装有 Chrome 或 Chromium、FFmpeg 和 Git。
NOTES
  if [ "$SIGNING" != certificate ]; then
    cat <<'NOTES'

### 首次打开

这个版本没有经过 Apple 公证，macOS 第一次会拦下它。先打开一次 Cut，再到「系统设置 → 隐私与安全性」点「仍要打开」。也可以在终端执行：

```bash
xattr -dr com.apple.quarantine /Applications/Cut.app
```
NOTES
  fi
  printf '\n可以用 `SHA256SUMS.txt` 校验下载的文件。\n'
} >"$notes"

flags=(--title "Cut $VERSION" --notes-file "$notes" --generate-notes)
if [ "$GITHUB_REF_TYPE" = tag ]; then
  flags+=(--verify-tag)
else
  flags+=(--target "$GITHUB_SHA")
fi
if [ "$PRERELEASE" = true ]; then flags+=(--prerelease); else flags+=(--latest); fi

url="$(gh release create "$TAG" "${assets[@]}" SHA256SUMS.txt --repo "$GITHUB_REPOSITORY" "${flags[@]}")"
echo "Published [$TAG]($url)" >>"$GITHUB_STEP_SUMMARY"
