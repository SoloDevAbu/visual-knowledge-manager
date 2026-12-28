$ErrorActionPreference = 'Stop'
trap { Write-Output "::error::Windows verification failed at line $($_.InvocationInfo.ScriptLineNumber) $($_.Exception.Message)"; exit 1 }
# The runtime is a host prerequisite, separate from the offline installer.
$runtimePath = "${env:ProgramFiles(x86)}\Microsoft\EdgeWebView\Application\*\msedgewebview2.exe"
if (!(Test-Path $runtimePath)) {
    $bootstrap = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrap
    $signature = Get-AuthenticodeSignature $bootstrap
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,') {
        throw 'WebView2 bootstrapper signature invalid'
    }
    $runtime = Start-Process $bootstrap -ArgumentList '/silent /install' -Wait -PassThru
    if ($runtime.ExitCode -ne 0) { throw "WebView2 setup failed $($runtime.ExitCode)" }
}
$binary = Resolve-Path 'src-tauri/target/release/visual-knowledge-manager.exe'
if ($env:MODE -eq 'package') {
    $installer = Get-Item 'src-tauri/target/release/bundle/nsis/*-setup.exe'
    Get-FileHash $installer.FullName
    $dest = Join-Path $env:RUNNER_TEMP 'vkm'
    $install = Start-Process $installer.FullName -ArgumentList "/S /D=$dest" -PassThru -Wait
    if ($install.ExitCode -ne 0) { throw "NSIS failed: $($install.ExitCode)" }
    $binary = Resolve-Path "$dest/visual-knowledge-manager.exe"
}
Write-Output "::notice::Binary bytes $((Get-Item $binary).Length)"
# Only this disposable runner enables WebView2 debugging.
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9321 --force-renderer-accessibility'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $env:RUNNER_TEMP 'vkm-webview'
$db = Join-Path $env:LOCALAPPDATA 'com.solodevabu.visualknowledgemanager/workspace.sqlite3'
if (Test-Path $db) { throw 'Expected clean runner' }
# Some hardened WebView2 configurations expose only the accessibility tree.
function Assert-NativeInteraction($window, $media = $false) {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($window)
    function Find-Control([string]$name) {
        $condition = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::NameProperty, $name)
        for ($i = 0; $i -lt 30; $i++) {
            $element = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
            if ($element) { return $element }
            Start-Sleep -Milliseconds 200
        }
        throw "Missing control $name"
    }
    if ($media) {
        $invoke = [System.Windows.Automation.InvokePattern]::Pattern
        (Find-Control 'Assets').GetCurrentPattern($invoke).Invoke()
        $buttons = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
            [System.Windows.Automation.ControlType]::Button)
        for ($i = 0; $i -lt 40; $i++) {
            $item = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $buttons) |
                Where-Object { $_.Current.Name -like '*check.wav*' } | Select-Object -First 1
            if ($item) { break }
            Start-Sleep -Milliseconds 200
        }
        if (!$item) { throw "Missing generated audio card" }
        $item.GetCurrentPattern($invoke).Invoke()
        $play = Find-Control 'Play'
        for ($i = 0; $i -lt 30 -and !$play.Current.IsEnabled; $i++) {
            Start-Sleep -Milliseconds 200
        }
        $play.GetCurrentPattern($invoke).Invoke()
        $null = Find-Control 'Pause'
        $seek = (Find-Control 'Seek').GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern)
        if ($seek.Current.Maximum -ne 90) { throw "Expected 90 second WAV" }
        $seek.SetValue(80)
        for ($i = 0; $i -lt 30 -and $seek.Current.Value -le 80; $i++) {
            Start-Sleep -Milliseconds 200
        }
        if ($seek.Current.Value -le 80) { throw "WAV clock did not advance after seek" }
        Write-Output "::notice::WebView2 PCM WAV played and sought beyond 80 seconds using UI Automation"
        return
    }
    $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
    $null = Find-Control "Local · v$version"
    $null = Find-Control "Your workspace"
    (Find-Control 'Settings').GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    (Find-Control 'Dark theme').GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
    $null = Find-Control 'Use light theme'
    $null = Find-Control "Local · v$version"
}

$timer = [Diagnostics.Stopwatch]::StartNew()
$app = Start-Process $binary -PassThru
try {
    do {
        if ($app.HasExited) { throw "App exited $($app.ExitCode)" }
        if ($timer.Elapsed.TotalSeconds -gt 45) {
            throw "No WebView2 target. Title $($app.MainWindowTitle), database $(Test-Path $db), error $lastError"
        }
        Start-Sleep -Milliseconds 200
        try {
            $targets = Invoke-RestMethod -NoProxy -TimeoutSec 3 http://127.0.0.1:9321/json/list
        } catch {
            $lastError = $_.Exception.Message
            $targets = @()
        }
        $app.Refresh()
        $accessible = $timer.Elapsed.TotalSeconds -gt 10 -and $app.MainWindowHandle -ne 0 -and (Test-Path $db)
    } until ($targets.url -match 'tauri.localhost' -or $accessible)
    if ($targets.url -match 'tauri.localhost') {
        Write-Output "::notice::WebView target detected after $($timer.ElapsedMilliseconds) ms"
        node scripts/webview.mjs
        if ($LASTEXITCODE -ne 0) { throw 'Native interaction failed' }
    } else {
        Write-Output "::notice::Checking installed app with Windows UI Automation"
        Assert-NativeInteraction $app.MainWindowHandle
        if ($env:MODE -eq 'full' -and $env:GITHUB_ACTIONS -eq 'true') {
            # Restart with a linked WAV in this job's initially empty profile.
            Stop-Process -Id $app.Id
            $app.WaitForExit()
            node --input-type=module -e "import {seedWave} from './scripts/codecs.mjs'; await seedWave(process.env,true)"
            if ($LASTEXITCODE -ne 0) { throw 'Could not create isolated WAV fixture' }
            $app = Start-Process $binary -PassThru
            $timer.Restart()
            do {
                Start-Sleep -Milliseconds 200
                $app.Refresh()
                if ($app.HasExited -or $timer.Elapsed.TotalSeconds -gt 30) { throw 'Native relaunch failed' }
            } until ($app.MainWindowHandle -ne 0)
            Assert-NativeInteraction $app.MainWindowHandle $true
        }
    }
    if (!(Test-Path $db)) { throw 'IPC database missing' }
} finally {
    if (!$app.HasExited) { Stop-Process -Id $app.Id }
}
