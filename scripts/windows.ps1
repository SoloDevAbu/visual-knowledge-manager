$ErrorActionPreference = 'Stop'
$binary = Resolve-Path 'src-tauri/target/release/visual-knowledge-manager.exe'
if ($env:MODE -eq 'package') {
    $installer = Get-Item 'src-tauri/target/release/bundle/nsis/*-setup.exe'
    Get-FileHash $installer.FullName
    $dest = Join-Path $env:RUNNER_TEMP 'vkm'
    $install = Start-Process $installer.FullName -ArgumentList "/S /D=$dest" -PassThru -Wait
    if ($install.ExitCode -ne 0) { throw "NSIS failed: $($install.ExitCode)" }
    $binary = Resolve-Path "$dest/visual-knowledge-manager.exe"
}
Write-Output "Binary bytes $((Get-Item $binary).Length)"
# Only this disposable runner enables WebView2 debugging.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9321'
$timer = [Diagnostics.Stopwatch]::StartNew()
$app = Start-Process $binary -PassThru
try {
    do {
        if ($app.HasExited -or $timer.Elapsed.TotalSeconds -gt 45) { throw 'No WebView2' }
        Start-Sleep -Milliseconds 200
        try { $targets = Invoke-RestMethod http://127.0.0.1:9321/json/list } catch { $targets = @() }
    } until ($targets.url -match 'tauri.localhost')
    Write-Output "WebView target detected after $($timer.ElapsedMilliseconds) ms"
    node scripts/webview.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Native interaction failed' }
} finally {
    if (!$app.HasExited) { Stop-Process -Id $app.Id }
}
