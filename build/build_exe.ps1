# 重新生成单文件 EXE：先 assemble，再复制页面、生成图标、编译
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

python build\assemble.py
if ($LASTEXITCODE -ne 0) { throw "assemble failed: $LASTEXITCODE" }
Copy-Item "index.html" "build\app.html" -Force
python build\make_icon.py
if ($LASTEXITCODE -ne 0) { throw "make_icon failed: $LASTEXITCODE" }

# 旧实例会锁住 exe，编译前先停掉（含历史版本化文件）
$running = Get-Process -Name "Lazada定价计算器*" -ErrorAction SilentlyContinue
if ($running) {
  $running | Stop-Process -Force
  Start-Sleep -Milliseconds 600
}

$verLine = Select-String -Path (Join-Path $root "src\calculator.template.html") -Pattern 'verEl\.textContent = "(v\d+)' | Select-Object -First 1
if (-not $verLine) { throw "version not found in calculator.template.html" }
$ver = $verLine.Matches[0].Groups[1].Value.ToUpper()

$appHtml = Join-Path $root "build\app.html"
$appIco = Join-Path $root "build\app.ico"
$outExe = Join-Path $root ("Lazada定价计算器{0}.exe" -f $ver)

& "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /platform:anycpu /optimize+ `
  "/out:$outExe" `
  "/win32icon:$appIco" `
  "/resource:$appHtml,app.html" `
  "/resource:$appIco,app.ico" `
  /reference:System.dll /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
  (Join-Path $root "src\LazadaHost.cs")
if ($LASTEXITCODE -ne 0) { throw "csc failed: $LASTEXITCODE" }

Get-ChildItem $outExe | ForEach-Object { "OK $($_.Length) bytes" }
