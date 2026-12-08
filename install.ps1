# 狐霖後室小幫手：安裝／更新（把擴充功能放到固定的資料夾，打開 Chrome 擴充功能頁）
param([switch]$Quiet)   # -Quiet：不開 Chrome、不跳視窗（測試用）
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$src = Join-Path $PSScriptRoot 'extension'
$dst = Join-Path $env:LOCALAPPDATA 'HulinHelper\extension'
Write-Host ''
Write-Host '=== 狐霖後室小幫手 安裝 ===' -ForegroundColor Yellow
if (-not (Test-Path (Join-Path $src 'manifest.json'))) {
  $m = '找不到 extension 資料夾。請先在壓縮檔上按右鍵 →「全部解壓縮」，再到解壓縮出來的資料夾裡執行「安裝小幫手」。'
  Write-Host $m -ForegroundColor Red
  if (-not $Quiet) { [System.Windows.Forms.MessageBox]::Show($m, '狐霖後室小幫手') | Out-Null }
  exit 1
}
$ver = (Get-Content (Join-Path $src 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
$updating = Test-Path (Join-Path $dst 'manifest.json')
New-Item -ItemType Directory -Force $dst | Out-Null
robocopy $src $dst /MIR /R:1 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) {
  $m = "複製檔案失敗（robocopy 代碼 $LASTEXITCODE）。如果 Chrome 正在用這個資料夾，先關掉 Chrome 再試一次。"
  Write-Host $m -ForegroundColor Red
  if (-not $Quiet) { [System.Windows.Forms.MessageBox]::Show($m, '狐霖後室小幫手') | Out-Null }
  exit 1
}
Write-Host "已放到：$dst（v$ver）" -ForegroundColor Green
if (-not $Quiet) { try { Set-Clipboard -Value $dst } catch {} }

$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
            "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
            "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if ($updating) {
  $msg = "已更新到 v$ver。`n`n請在 Chrome 的擴充功能頁找到「狐霖後室小幫手」，按它的 ↻（重新載入），再重新整理遊戲頁就好。"
} else {
  $msg = "檔案已經放好（v$ver），資料夾位置也已經複製到剪貼簿。`n`n接下來在 Chrome 的擴充功能頁：`n" +
         "1. 打開右上角的「開發人員模式」`n" +
         "2. 按左上角的「載入未封裝項目」`n" +
         "3. 在跳出來的視窗上方「資料夾」欄位按 Ctrl+V 貼上，按 Enter，再按「選擇資料夾」`n" +
         "4. 打開或重新整理遊戲頁 https://hulin-backrooms-rpg.web.app/`n" +
         "5. 第一次使用：在遊戲頁按一下工具列上的小幫手圖示（授權截圖）`n`n" +
         "之後要更新：下載新版、再執行一次「安裝小幫手」，然後在擴充功能頁按 ↻ 就好。"
}
if ($Quiet) { }
elseif ($chrome) { Start-Process $chrome 'chrome://extensions/' }
else { $msg = "找不到 Chrome。請自己打開 Chrome，在網址列輸入 chrome://extensions`n`n" + $msg }
Write-Host ''
Write-Host $msg
if (-not $Quiet) { [System.Windows.Forms.MessageBox]::Show($msg, '狐霖後室小幫手') | Out-Null }
