[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Root,
    [string]$Source,
    [string]$BaselineVersion,
    [switch]$Resume
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Check-Exit([string]$Action) {
    if ($LASTEXITCODE -ne 0) { throw "$Action failed (exit $LASTEXITCODE)" }
}
function Read-Json([string]$File) {
    return [IO.File]::ReadAllText($File, [Text.Encoding]::UTF8) | ConvertFrom-Json
}
function Write-Json([string]$File, $Data) {
    [IO.File]::WriteAllText($File, ($Data | ConvertTo-Json -Depth 32), $utf8)
}
function Assert-File([string]$File) {
    if (!(Test-Path -LiteralPath $File -PathType Leaf)) { throw "Expected file: $File" }
}
function Assert-EqualHash([string]$Expected, [string]$Actual) {
    Assert-File $Expected
    Assert-File $Actual
    if ((Get-FileHash -LiteralPath $Expected).Hash -ne (Get-FileHash -LiteralPath $Actual).Hash) {
        throw "Hash mismatch: $Actual"
    }
}

# -Root is a disposable validation directory outside the source checkout.
if (!$Source) {
    $snapshot = Join-Path $Root 'src'
    $Source = if (Test-Path -LiteralPath $snapshot) { $snapshot } else { Split-Path -Parent $PSScriptRoot }
}
$Source = (Resolve-Path -LiteralPath $Source).Path
$Root = [IO.Path]::GetFullPath($Root)
if ($Root -eq $Source -or $Root.StartsWith($Source.TrimEnd('\') + '\',[StringComparison]::OrdinalIgnoreCase)) {
    throw 'Choose a validation root outside the source checkout'
}
$dist = Join-Path $Root 'dist'
$src = Join-Path $dist 'workspace'
$desktop = Join-Path $src 'apps\desktop'
$manifest = Join-Path $desktop 'package.json'
$updateTest = Join-Path $src 'scripts\windows-update-smoke.mjs'
$sourceManifest = Join-Path $Source 'apps\desktop\package.json'
Assert-File $sourceManifest
Assert-File (Join-Path $Source 'scripts\windows-update-smoke.mjs')
[void][IO.Directory]::CreateDirectory($dist)
$inputFile = Join-Path $dist 'update-input.json'
$current = (Read-Json $sourceManifest).version
if ($current -notmatch '^\d+\.\d+\.\d+$') { throw 'This smoke uses the stable latest.yml update channel' }
$versionParts = [version]$current
if (!$BaselineVersion) {
    if ($versionParts.Build -gt 0) { $BaselineVersion = "$($versionParts.Major).$($versionParts.Minor).$($versionParts.Build - 1)" }
    elseif ($versionParts.Minor -gt 0) { $BaselineVersion = "$($versionParts.Major).$($versionParts.Minor - 1).99" }
    elseif ($versionParts.Major -gt 0) { $BaselineVersion = "$($versionParts.Major - 1).99.99" }
    else { throw 'No lower stable version exists for this candidate' }
}
if ($BaselineVersion -notmatch '^\d+\.\d+\.\d+$' -or [version]$BaselineVersion -ge $versionParts) {
    throw 'BaselineVersion must be a lower stable version'
}
if (Test-Path -LiteralPath $inputFile) {
    if (!$Resume) { throw "This run already has an identity; pass -Resume or choose a fresh -Root" }
    $state = Read-Json $inputFile
    if ($state.root -ne $Root -or $state.src -ne $src -or $state.toVersion -ne $current -or $state.fromVersion -ne $BaselineVersion -or $state.productName -notmatch '^SuperWikiSmoke[a-f0-9]{12}$') {
        throw 'Existing state does not belong to this test root'
    }
} else {
    $suffix = [Guid]::NewGuid().ToString('N').Substring(0,12)
    $product = 'SuperWikiSmoke' + $suffix
    $package = 'superwiki-smoke-' + $suffix
    $install = Join-Path $dist 'installed'
    $state = [ordered]@{
        root=$Root; src=$src; dist=$dist
        candidateDir=(Join-Path $dist 'candidate'); baselineDir=(Join-Path $dist 'baseline')
        installDir=$install; executable=(Join-Path $install ($product + '.exe'))
        fromVersion=$BaselineVersion; toVersion=$current; appId=('org.superwiki.smoke.' + $suffix)
        productName=$product; shortcutName=$product; packageName=$package; cacheName=($package + '-updater')
    }
    Write-Json $inputFile $state
}
# The build copy has its own manifests, dist and pnpm workspace links. Preserve the source checkout.
& robocopy.exe $Source $src /E /XJ /R:1 /W:1 /NFL /NDL /NJH /NJS /NP /XD .git node_modules .pnpm-store dist release artifacts .superwiki /XF *.tsbuildinfo
if ($LASTEXITCODE -ge 8) { throw "Copying sources failed (robocopy $LASTEXITCODE)" }
$original = [IO.File]::ReadAllBytes($manifest)
$priorTag = $env:GITHUB_REF_NAME
$priorCli = $env:SUPERWIKI_TEST_CLI
$priorDesktop = $env:SUPERWIKI_TEST_DESKTOP_EXECUTABLE
$priorData = $env:SUPERWIKI_DESKTOP_DATA
$priorBackground = $env:SUPERWIKI_TEST_BACKGROUND
Push-Location -LiteralPath $src
try {
    & pnpm.cmd install --frozen-lockfile
    Check-Exit 'Frozen workspace install'
    Write-Output '[1/5] Build and install the CLI tarball into this run only'
    & pnpm.cmd package:cli
    Check-Exit 'CLI packaging'
    $tgzName = "superwiki-$current.tgz"
    $tgz = Join-Path $dist $tgzName
    Copy-Item -LiteralPath (Join-Path $src ('artifacts\' + $tgzName)) -Destination $tgz -Force
    $prefix = Join-Path $dist 'npm-prefix'
    $cache = Join-Path $dist 'npm-cache'
    & npm.cmd install --global --prefix $prefix --cache $cache --offline --ignore-scripts --no-audit --no-fund $tgz
    Check-Exit 'Isolated offline npm install'
    $env:SUPERWIKI_TEST_CLI = Join-Path $prefix 'superwiki.cmd'
    $env:GITHUB_REF_NAME = 'v' + $current
    Assert-File $env:SUPERWIKI_TEST_CLI
    & node.exe --test scripts/release-cli-smoke.mjs
    Check-Exit 'Installed npm shim and CLI smoke'

    Write-Output '[2/5] Build the two isolated NSIS packages'
    $pkg = Read-Json $manifest
    $pkg.build.appId = $state.appId
    $pkg.build.productName = $state.productName
    $pkg.build.nsis | Add-Member -Force -MemberType NoteProperty -Name shortcutName -Value $state.shortcutName
    $pkg | Add-Member -Force -MemberType NoteProperty -Name productName -Value $state.productName
    $pkg.build | Add-Member -Force -MemberType NoteProperty -Name extraMetadata -Value ([ordered]@{
        name=$state.packageName; productName=$state.productName
    })
    Write-Json $manifest $pkg
    try {
        & pnpm.cmd --filter '@superwiki/desktop' build
        Check-Exit 'Build Electron with isolated app identity'
        Push-Location -LiteralPath $desktop
        try {
            foreach ($build in @(
                @{Dir=$state.candidateDir; Version=$state.toVersion},
                @{Dir=$state.baselineDir; Version=$state.fromVersion}
            )) {
                $directory = $build.Dir
                $version = $build.Version
                & pnpm.cmd exec electron-builder --win nsis --x64 --publish never "--config.directories.output=$directory" "--config.extraMetadata.version=$version"
                Check-Exit "NSIS build $version"
                $installer = Join-Path $directory "SuperWiki-Setup-$version-x64.exe"
                Assert-File $installer
                Assert-File ($installer + '.blockmap')
                Assert-File (Join-Path $directory 'latest.yml')
                $updaterConfig = Join-Path $directory 'win-unpacked\resources\app-update.yml'
                Assert-File $updaterConfig
                $expectedCache = '(?m)^updaterCacheDirName:\s*' + [regex]::Escape($state.cacheName) + '\s*$'
                if ([IO.File]::ReadAllText($updaterConfig) -notmatch $expectedCache) {
                    throw "Packaged updater did not get an isolated cache: $updaterConfig"
                }
            }
        } finally { Pop-Location }
    } finally { [IO.File]::WriteAllBytes($manifest, $original) }

    Write-Output '[3/5] Install the isolated baseline'
    $oldInstaller = Join-Path $state.baselineDir ("SuperWiki-Setup-" + $state.fromVersion + "-x64.exe")
    $install = Start-Process -FilePath $oldInstaller -ArgumentList ("/S /D=" + $state.installDir) -Wait -PassThru
    if ($install.ExitCode -ne 0) { throw "Baseline install failed (exit $($install.ExitCode))" }
    $relativeExe = $state.productName + '.exe'
    Assert-EqualHash (Join-Path $state.baselineDir ('win-unpacked\' + $relativeExe)) $state.executable
    $shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) ($state.shortcutName + '.lnk')
    Assert-File $shortcut
    $wsh = New-Object -ComObject WScript.Shell
    if ($wsh.CreateShortcut($shortcut).TargetPath -ne $state.executable) { throw 'Baseline shortcut target mismatch' }
    $desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) ($state.shortcutName + '.lnk')
    foreach ($linkPath in @($shortcut, $desktopLink)) {
        Assert-File $linkPath
        $link = $wsh.CreateShortcut($linkPath)
        $link.TargetPath = Join-Path $dist ('previous-install\' + $relativeExe)
        $link.Save()
    }

    Write-Output '[4/5] Check, download, install and relaunch using the loopback update feed'
    $env:SUPERWIKI_DESKTOP_DATA = $null
    $env:SUPERWIKI_TEST_DESKTOP_EXECUTABLE = $null
    $env:SUPERWIKI_TEST_BACKGROUND = $null
    & node.exe $updateTest --root $Root
    Check-Exit 'Native update and relaunch'
    $unpacked = Join-Path $state.candidateDir 'win-unpacked'
    Assert-EqualHash (Join-Path $unpacked $relativeExe) $state.executable
    Assert-EqualHash (Join-Path $unpacked 'resources\app.asar') (Join-Path $state.installDir 'resources\app.asar')
    foreach ($linkPath in @($shortcut, $desktopLink)) {
        Assert-File $linkPath
        if ($wsh.CreateShortcut($linkPath).TargetPath -ne $state.executable) { throw "Updated shortcut target mismatch: $linkPath" }
    }
    $cliDist = Join-Path $prefix 'node_modules\superwiki\dist'
    $desktopCli = Join-Path $state.installDir 'resources\cli\dist'
    foreach ($file in Get-ChildItem -LiteralPath $cliDist -File -Recurse -Force) {
        $relative = $file.FullName.Substring($cliDist.Length + 1)
        Assert-EqualHash $file.FullName (Join-Path $desktopCli $relative)
    }

    Write-Output '[5/5] Smoke the updated executable and uninstall the temporary product'
    $env:SUPERWIKI_TEST_DESKTOP_EXECUTABLE = $state.executable
    $env:SUPERWIKI_TEST_BACKGROUND = '1'
    & node.exe --test tests/e2e/knowledge-folder.test.mjs
    Check-Exit 'Newly updated desktop snapshot IPC'
    $uninstallers = @(Get-ChildItem -LiteralPath $state.installDir -File -Filter 'Uninstall*.exe')
    if ($uninstallers.Count -ne 1 -or $uninstallers[0].Name -ne ("Uninstall " + $state.productName + ".exe")) {
        throw 'Refusing to uninstall without the unique test product uninstaller'
    }
    $uninstall = Start-Process -FilePath $uninstallers[0].FullName -ArgumentList '/S' -Wait -PassThru
    if ($uninstall.ExitCode -ne 0) { throw "Test product uninstall failed (exit $($uninstall.ExitCode))" }
    $deadline = [datetime]::UtcNow.AddSeconds(45)
    while ((Test-Path -LiteralPath $state.executable) -or (Test-Path -LiteralPath $shortcut) -or (Test-Path -LiteralPath $desktopLink)) {
        if ([datetime]::UtcNow -gt $deadline) { throw 'Uninstall did not remove the executable or shortcuts' }
        Start-Sleep -Milliseconds 500
    }
    # Remove only data owned by this randomly named test installation.
    $id = $state.productName.Substring('SuperWikiSmoke'.Length)
    if ($id -notmatch '^[a-f0-9]{12}$' -or $state.cacheName -ne "superwiki-smoke-$id-updater") {
        throw 'Refusing to clean an unexpected app data or updater cache directory'
    }
    foreach ($dir in @((Join-Path $env:APPDATA $state.productName), (Join-Path $env:LOCALAPPDATA $state.cacheName))) {
        if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
    }
    Write-Output "Native package, installation, update and uninstall checks passed. Results: $dist"
} finally {
    Pop-Location
    $env:GITHUB_REF_NAME = $priorTag
    $env:SUPERWIKI_TEST_CLI = $priorCli
    $env:SUPERWIKI_TEST_DESKTOP_EXECUTABLE = $priorDesktop
    $env:SUPERWIKI_DESKTOP_DATA = $priorData
    $env:SUPERWIKI_TEST_BACKGROUND = $priorBackground
}
