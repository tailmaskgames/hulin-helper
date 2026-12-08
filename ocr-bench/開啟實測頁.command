#!/bin/bash
# 開一個只在本機的小伺服器，用 Chrome 打開 OCR 實測頁。關掉這個終端機視窗就停止。
cd "$(dirname "$0")" || exit 1
PORT=8765
URL="http://localhost:$PORT/"
/usr/bin/open -a "Google Chrome" "$URL" 2>/dev/null || /usr/bin/open "$URL"
echo "OCR 實測頁：$URL（關掉這個視窗就會停止）"
exec /usr/bin/python3 -m http.server $PORT --bind 127.0.0.1
