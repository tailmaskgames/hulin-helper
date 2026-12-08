#!/bin/bash
# 狐霖後室小幫手：Mac 安裝／更新（把擴充功能放到固定的資料夾，打開 Chrome 擴充功能頁）
# 用法：雙擊執行；或在「終端機」輸入 bash 加空格，把這個檔案拖進去按 Enter
#   --quiet：不開 Chrome、不跳視窗、不動剪貼簿（測試用）
#   環境變數 HULIN_DEST：改安裝位置（測試用）

QUIET=0
[ "$1" = "--quiet" ] && QUIET=1

DIR="$(cd "$(dirname "$0")" && pwd)"
DST="${HULIN_DEST:-$HOME/Library/Application Support/HulinHelper/extension}"
TITLE="狐霖後室小幫手"
TMP=""

cleanup() { [ -n "$TMP" ] && rm -rf "$TMP"; }
trap cleanup EXIT

say() {
  echo ""
  echo "$1"
  if [ $QUIET -eq 0 ]; then
    /usr/bin/osascript -e 'on run argv' \
      -e 'display dialog (item 1 of argv) buttons {"好"} default button 1 with title (item 2 of argv)' \
      -e 'end run' "$1" "$TITLE" >/dev/null 2>&1
  fi
}
fail() { say "$1"; exit 1; }

echo ""
echo "=== $TITLE 安裝（Mac）==="

# 找擴充功能來源：正常解壓縮是 extension/ 資料夾；
# Windows 打包的壓縮檔在 Mac 上可能解成「名稱裡帶反斜線的一整排檔案」，這種情況就自己還原成資料夾
SRC="$DIR/extension"
if [ ! -f "$SRC/manifest.json" ]; then
  shopt -s nullglob
  flat=( "$DIR"/*'\extension\'* )
  shopt -u nullglob
  if [ ${#flat[@]} -gt 0 ]; then
    TMP="$(mktemp -d)"
    SRC="$TMP/extension"
    for f in "${flat[@]}"; do
      [ -f "$f" ] || continue
      name="$(basename "$f")"
      rel="${name#*\\extension\\}"
      rel="${rel//\\//}"
      mkdir -p "$SRC/$(dirname "$rel")"
      cp "$f" "$SRC/$rel" || fail "還原檔案失敗：$name"
    done
  fi
fi
if [ ! -f "$SRC/manifest.json" ]; then
  fail "找不到 extension 資料夾。請先把壓縮檔解壓縮（雙擊壓縮檔），再到解壓縮出來的資料夾裡執行「安裝小幫手」。"
fi

VER="$(/usr/bin/plutil -extract version raw -o - "$SRC/manifest.json" 2>/dev/null)"
[ -z "$VER" ] && VER="?"
UPDATING=0
[ -f "$DST/manifest.json" ] && UPDATING=1

mkdir -p "$DST" || fail "建立資料夾失敗：$DST"
/usr/bin/rsync -a --delete "$SRC/" "$DST/" || fail "複製檔案失敗。如果 Chrome 正在用這個資料夾，先關掉 Chrome 再試一次。"
# 拿掉「從網路下載」標記，避免系統擋檔案
/usr/bin/xattr -dr com.apple.quarantine "$DST" 2>/dev/null
echo "已放到：$DST（v$VER）"

[ $QUIET -eq 0 ] && printf '%s' "$DST" | /usr/bin/pbcopy

# 找 Chrome
CHROME_APP=""
for p in "/Applications/Google Chrome.app" "$HOME/Applications/Google Chrome.app"; do
  [ -d "$p" ] && { CHROME_APP="$p"; break; }
done
if [ -z "$CHROME_APP" ]; then
  CHROME_APP="$(/usr/bin/mdfind "kMDItemCFBundleIdentifier == 'com.google.Chrome'" 2>/dev/null | head -n 1)"
fi

if [ $UPDATING -eq 1 ]; then
  MSG="已更新到 v$VER。

請在 Chrome 的擴充功能頁找到「狐霖後室小幫手」，按它的 ↻（重新載入），再重新整理遊戲頁就好。"
else
  MSG="檔案已經放好（v$VER），資料夾位置也已經複製到剪貼簿。

接下來在 Chrome 的擴充功能頁：
1. 打開右上角的「開發人員模式」
2. 按左上角的「載入未封裝項目」
3. 在跳出來的視窗按 ⌘⇧G（Command+Shift+G），按 ⌘V 貼上，按 Enter，再按「選取」
4. 打開或重新整理遊戲頁 https://hulin-backrooms-rpg.web.app/
5. 第一次使用：在遊戲頁按一下工具列上的小幫手圖示（授權截圖）

之後要更新：下載新版、再執行一次「安裝小幫手」，然後在擴充功能頁按 ↻ 就好。"
fi

if [ $QUIET -eq 1 ]; then
  :
elif [ -n "$CHROME_APP" ]; then
  if /usr/bin/pgrep -x "Google Chrome" >/dev/null; then
    # Chrome 已開著：直接把網址交給正在跑的 Chrome 開新分頁
    "$CHROME_APP/Contents/MacOS/Google Chrome" "chrome://extensions/" >/dev/null 2>&1 &
  else
    /usr/bin/open -a "$CHROME_APP" --args "chrome://extensions/"
  fi
else
  MSG="找不到 Chrome。請自己打開 Chrome，在網址列輸入 chrome://extensions

$MSG"
fi

say "$MSG"
exit 0
