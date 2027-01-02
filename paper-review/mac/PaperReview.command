#!/bin/bash
# Starts Paper Review on a Mac. The first time, it downloads Node.js and LaTeX into ~/Library/PaperReview. After that it
# works offline.
set -euo pipefail

folder="$(cd "$(dirname "$0")" && pwd)"
store="$HOME/Library/PaperReview"

version=@VERSION@
case "$(uname -m)" in
  arm64) arch=arm64 checksum=@ARM64@ ;;
  *) arch=x64 checksum=@X64@ ;;
esac

# macOS marks downloaded files and then refuses to open them with a double click. Running this once takes the mark off.
xattr -dr com.apple.quarantine "$folder" 2>/dev/null || true

# Keeps the Mac awake while it works.
setup() { caffeinate -i perl "$folder/app/setup.pl" "$store" "$@"; }

node="$store/node-$version"
[ -x "$node" ] || setup node "$version" "$arch" "$checksum"

# A complete MacTeX does just as well.
TEX_BIN=/Library/TeX/texbin
if [ ! -f "$(cd -P "$TEX_BIN" 2>/dev/null && pwd)/../../tlpkg/tlpobj/scheme-full.tlpobj" ]; then
  TEX_BIN="$store/texlive/bin/universal-darwin"
  [ -f "$store/texlive/complete" ] || setup texlive full
fi

export TEX_BIN DATA_DIR="$HOME/Paper Review" WEB_DIR="$folder/app/web"
exec "$node" "$folder/app/server.cjs"
