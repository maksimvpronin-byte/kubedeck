#requires -Version 5.1
<#
.SYNOPSIS
Canonical KubeDeck Node-only Windows package builder.

.DESCRIPTION
Runs source verification, typecheck, desktop build, Gateway tests,
electron-builder packaging, and release-payload verification.
Python is not required and npm dependencies are not reinstalled unless
-InstallNpmDeps is explicitly supplied.
#>

[CmdletBinding()]
param(
    [switch]$InstallNpmDeps
)

$ErrorActionPreference = "Stop"

function Write-Step {
    param([Parameter(Mandatory = $true)][string]$Title)
    Write-Host ""
    Write-Host "==> $Title" -ForegroundColor Cyan
}

function Write-Info {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host $Message -ForegroundColor Gray
}

function Write-Ok {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host $Message -ForegroundColor Green
}

function Assert-Command {
    param([Parameter(Mandatory = $true)][string]$Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Required command '$Name' was not found in PATH."
    }
}

function Invoke-Native {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @()
    )
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $FilePath $($Arguments -join ' ')"
    }
}

function Read-JsonFile {
    param([Parameter(Mandatory = $true)][string]$Path)
    return (Get-Content -LiteralPath $Path -Raw).TrimStart([char]0xFEFF) | ConvertFrom-Json
}

function Assert-ProjectRoot {
    param([Parameter(Mandatory = $true)][string]$Path)
    foreach ($RelativePath in @(
        "package.json",
        "apps\desktop\package.json",
        "apps\desktop\src\main\main.ts",
        "scripts\verify-node-only.ps1"
    )) {
        $FullPath = Join-Path $Path $RelativePath
        if (-not (Test-Path -LiteralPath $FullPath)) {
            throw "This script must be run from the KubeDeck repository root. Missing: $RelativePath"
        }
    }
}

function Assert-VersionConsistency {
    param(
        [Parameter(Mandatory = $true)][string]$RootPackageJson,
        [Parameter(Mandatory = $true)][string]$DesktopPackageJson
    )
    $RootPkg = Read-JsonFile -Path $RootPackageJson
    $DesktopPkg = Read-JsonFile -Path $DesktopPackageJson
    if ($RootPkg.version -ne $DesktopPkg.version) {
        throw "Version mismatch: package.json=$($RootPkg.version), apps/desktop/package.json=$($DesktopPkg.version)"
    }
    Write-Ok "Project version: $($RootPkg.version)"
    return $RootPkg.version
}

function Test-NpmDependenciesReady {
    param([Parameter(Mandatory = $true)][string]$Root)
    $RequiredBins = @(
        @("node_modules\.bin\biome.cmd"),
        @("node_modules\.bin\tsc.cmd", "apps\desktop\node_modules\.bin\tsc.cmd"),
        @("node_modules\.bin\vite.cmd", "apps\desktop\node_modules\.bin\vite.cmd"),
        @("node_modules\.bin\electron-builder.cmd", "apps\desktop\node_modules\.bin\electron-builder.cmd")
    )
    foreach ($Candidates in $RequiredBins) {
        $Found = $Candidates | Where-Object { Test-Path -LiteralPath (Join-Path $Root $_) }
        if (-not $Found) {
            return $false
        }
    }
    $DesktopPackage = Read-JsonFile -Path (Join-Path $Root "apps\desktop\package.json")
    foreach ($Dependency in $DesktopPackage.dependencies.PSObject.Properties.Name) {
        $ModulePath = $Dependency.Replace('/', '\')
        if (-not (Test-Path -LiteralPath (Join-Path $Root "node_modules\$ModulePath")) -and
            -not (Test-Path -LiteralPath (Join-Path $Root "apps\desktop\node_modules\$ModulePath"))) {
            return $false
        }
    }
    return $true
}

function Ensure-NpmDependencies {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [switch]$Install
    )
    if ($Install) {
        Write-Info "Installing npm dependencies because -InstallNpmDeps was specified."
        Invoke-Native -FilePath "npm.cmd" -Arguments @("ci", "--no-audit", "--no-fund")
        if (-not (Test-NpmDependenciesReady -Root $Root)) {
            throw "npm dependencies are still incomplete after npm ci."
        }
        Write-Ok "npm dependencies installed."
        return
    }
    if (-not (Test-NpmDependenciesReady -Root $Root)) {
        throw "npm dependencies are incomplete. Run 'npm.cmd ci --no-audit --no-fund', or rerun with -InstallNpmDeps."
    }
    Write-Ok "npm dependencies OK."
}

function Test-NodeExpression {
    param([Parameter(Mandatory = $true)][string]$Expression)
    # Asks node a yes/no question without letting the asking fail the build.
    #
    # Under `$ErrorActionPreference = "Stop"` anything a native command writes
    # to stderr becomes a terminating error, whatever its exit code - and node
    # writes an ExperimentalWarning to stderr the moment a CommonJS `require`
    # reaches an ES module, which is what rolldown now is. So the probe below
    # reported "rolldown loads fine" as a failure of the whole build, and did it
    # only where PowerShell 5.1 is the shell, which is every Windows runner.
    $Previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & node -e $Expression 2>&1 | Out-Null
        return ($LASTEXITCODE -eq 0)
    }
    finally {
        $ErrorActionPreference = $Previous
    }
}

function Ensure-RolldownNativeModule {
    param([Parameter(Mandatory = $true)][string]$Root)
    Push-Location $Root
    try {
        if (Test-NodeExpression -Expression "require('rolldown')") {
            Write-Ok "Rolldown native module OK."
            return
        }
        $RolldownVersion = (& node -p "require('./node_modules/rolldown/package.json').version").Trim()
        if (-not $RolldownVersion) {
            throw "Unable to determine installed Rolldown version."
        }
        Write-Info "Repairing missing Rolldown Windows optional dependency for version $RolldownVersion."
        Invoke-Native -FilePath "npm.cmd" -Arguments @(
            "install",
            "--no-save",
            "--package-lock=false",
            "@rolldown/binding-win32-x64-msvc@$RolldownVersion"
        )
    }
    finally {
        Pop-Location
    }
}

function Ensure-NodePtyElectronModule {
    param([Parameter(Mandatory = $true)][string]$Root)
    Push-Location $Root
    try {
        $ElectronVersion = (& node -p "require('./apps/desktop/package.json').devDependencies.electron.replace(/^[^0-9]*/, '')").Trim()
        if (-not $ElectronVersion) {
            throw "Unable to determine Electron version."
        }
        $ElectronRebuild = Join-Path $Root "node_modules\.bin\electron-rebuild.cmd"
        $ElectronBin = Join-Path $Root "node_modules\.bin\electron.cmd"
        if (-not (Test-Path -LiteralPath $ElectronRebuild)) {
            throw "@electron/rebuild is unavailable. Run: npm.cmd ci --no-audit --no-fund"
        }
        if (-not (Test-Path -LiteralPath $ElectronBin)) {
            throw "Electron executable is unavailable. Run: npm.cmd ci --no-audit --no-fund"
        }
        Invoke-Native -FilePath "node" -Arguments @((Join-Path $Root "scripts\ensure-electron.cjs"))
        $ProbeArgs = @("-e", "require('node-pty'); console.log('node-pty Electron OK:', process.versions.electron, process.arch)")
        $PreviousElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE
        try {
            $env:ELECTRON_RUN_AS_NODE = "1"
            & $ElectronBin @ProbeArgs
            if ($LASTEXITCODE -ne 0) {
                Write-Info "Rebuilding node-pty for Electron $ElectronVersion win32 x64."
                Invoke-Native -FilePath $ElectronRebuild -Arguments @(
                    "--force",
                    "--only", "node-pty",
                    "--version", $ElectronVersion,
                    "--arch", "x64",
                    "--module-dir", (Join-Path $Root "apps\desktop")
                )
                Invoke-Native -FilePath $ElectronBin -Arguments $ProbeArgs
            }
        }
        finally {
            $env:ELECTRON_RUN_AS_NODE = $PreviousElectronRunAsNode
        }
        Write-Ok "node-pty Electron module OK."
    }
    finally {
        Pop-Location
    }
}

function Stop-KubeDeckProcesses {
    param([Parameter(Mandatory = $true)][string]$Root)
    $SelfPid = $PID
    try {
        Get-CimInstance Win32_Process | Where-Object {
            $_.ProcessId -ne $SelfPid -and
            $_.Name -in @("KubeDeck.exe", "electron.exe", "node.exe") -and
            ($_.CommandLine -like "*$Root*" -or $_.CommandLine -like "*KubeDeck-Portable*")
        } | ForEach-Object {
            Write-Info "Stopping process $($_.Name) PID=$($_.ProcessId)"
            Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
        }
    }
    catch {
        Write-Host "Could not inspect process command lines: $($_.Exception.Message)" -ForegroundColor Yellow
    }
}

function Invoke-NodeOnlyVerification {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [string]$Release = ""
    )
    $VerifyScript = Join-Path $Root "scripts\verify-node-only.ps1"
    $Arguments = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $VerifyScript, "-ProjectRoot", $Root)
    if ($Release) {
        $Arguments += @("-ReleaseDir", $Release)
    }
    Invoke-Native -FilePath "powershell.exe" -Arguments $Arguments
}

$Root = Split-Path -Parent $PSScriptRoot
$DesktopDir = Join-Path $Root "apps\desktop"
$ReleaseDir = Join-Path $DesktopDir "release"
$RootPackageJson = Join-Path $Root "package.json"
$DesktopPackageJson = Join-Path $DesktopDir "package.json"

try {
    if ($env:OS -ne "Windows_NT") {
        throw "Windows packaging must be run on Windows."
    }

    Set-Location $Root

    Write-Step "Validating Node-only project"
    Assert-ProjectRoot -Path $Root
    $ProjectVersion = Assert-VersionConsistency `
        -RootPackageJson $RootPackageJson `
        -DesktopPackageJson $DesktopPackageJson
    Invoke-NodeOnlyVerification -Root $Root

    Write-Step "Checking required commands"
    Assert-Command -Name "node"
    Assert-Command -Name "npm.cmd"
    Assert-Command -Name "powershell.exe"
    $NodeVersionParts = @((& node -p "process.versions.node").Trim().Split('.') | ForEach-Object { [int]$_ })
    if ($NodeVersionParts[0] -lt 22 -or ($NodeVersionParts[0] -eq 22 -and $NodeVersionParts[1] -lt 12)) {
        throw "Node.js 22.12 or newer is required for Electron 43 tooling."
    }
    Write-Ok "Required commands OK. Python is not required."

    Write-Step "Checking npm dependencies"
    Ensure-NpmDependencies -Root $Root -Install:$InstallNpmDeps

    Write-Step "Checking native modules"
    Ensure-RolldownNativeModule -Root $Root
    Ensure-NodePtyElectronModule -Root $Root

    Write-Step "Cleaning packaging output"
    Stop-KubeDeckProcesses -Root $Root
    Start-Sleep -Milliseconds 500
    if (Test-Path -LiteralPath $ReleaseDir) {
        Remove-Item -LiteralPath $ReleaseDir -Recurse -Force
    }

    Write-Step "Running source verification gate"
    Invoke-Native -FilePath "npm.cmd" -Arguments @("run", "verify")

    Write-Step "Building Windows packages"
    Push-Location $DesktopDir
    try {
        $env:CSC_IDENTITY_AUTO_DISCOVERY = "false"
        $UnsignedUpdaterArgs = @()
        if (-not $env:WIN_CSC_LINK -and -not $env:CSC_LINK) {
            # This release pipeline also builds without Authenticode credentials. Keep those builds compatible with updater 6.
            $UnsignedUpdaterArgs = @("--", "--config.win.verifyUpdateCodeSignature=false")
        }
        Invoke-Native -FilePath "npm.cmd" -Arguments (@("run", "dist:win") + $UnsignedUpdaterArgs)
        Invoke-Native -FilePath "npm.cmd" -Arguments (@("run", "dist:win:msi") + $UnsignedUpdaterArgs)
    }
    finally {
        Pop-Location
    }

    $MsiName = "KubeDeck-Setup-$ProjectVersion-x64.msi"
    Move-Item -LiteralPath (Join-Path $ReleaseDir "msi\$MsiName") -Destination $ReleaseDir

    Write-Step "Validating release output"
    Invoke-NodeOnlyVerification -Root $Root -Release $ReleaseDir

    Write-Host ""
    Write-Host "Done." -ForegroundColor Green
    Write-Host "Project version: $ProjectVersion" -ForegroundColor Green
    Write-Host "Windows packages:" -ForegroundColor Green
    foreach ($Name in @("KubeDeck-Setup-$ProjectVersion-x64.exe", "KubeDeck-Portable-$ProjectVersion-x64.exe", $MsiName)) {
        Write-Host "  $(Join-Path $ReleaseDir $Name)" -ForegroundColor Green
    }
}
catch {
    Write-Host ""
    Write-Host "Windows packaging failed." -ForegroundColor Red
    Write-Host $_.Exception.Message -ForegroundColor Red
    exit 1
}
