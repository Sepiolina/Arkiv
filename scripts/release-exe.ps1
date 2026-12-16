<#
.SYNOPSIS
    Builds and packages Windows .exe release artifacts for Arkiv.

.DESCRIPTION
    Performs preflight toolchain checks, verifies version consistency across all
    manifests (or bumps them when -Version is supplied), runs lint and unit tests,
    builds the Tauri v2 desktop application (.exe + optional NSIS/MSI installers)
    and arkiv-cli.exe, packages a ready-to-run portable zip (with portable.txt),
    and writes SHA256SUMS.txt into release/v<version>/.

.PARAMETER Version
    Optional semver string (e.g. "0.3.0") to bump across package.json,
    src-tauri/tauri.conf.json, src-tauri/Cargo.toml, crates/arkiv-core/Cargo.toml,
    crates/arkiv-cli/Cargo.toml, and Cargo.lock before building.

.PARAMETER Bundles
    Tauri installer bundles to build: "all" (NSIS .exe + MSI), "nsis" (.exe setup only),
    "msi" (MSI only), or "none" (standalone arkiv.exe + portable zip only).
    Defaults to "all".

.PARAMETER OutputDir
    Directory where packaged release artifacts are written.
    Defaults to "<repo>\release\v<version>".

.PARAMETER SkipTests
    Skip TypeScript typecheck, Vitest frontend tests, and Rust workspace tests.

.PARAMETER SkipCli
    Skip building the standalone arkiv-cli.exe binary.

.PARAMETER InstallDeps
    Force running `npm ci` (or `npm install`) before building.

.PARAMETER CleanTarget
    Run `cargo clean --release` before compiling.

.PARAMETER PackageOnly
    Skip compiling and package existing release binaries already present in target/release/.

.EXAMPLE
    .\scripts\release-exe.ps1

.EXAMPLE
    .\scripts\release-exe.ps1 -Bundles nsis -SkipTests

.EXAMPLE
    .\scripts\release-exe.ps1 -Version 0.3.0
#>
[CmdletBinding()]
param(
    [string]$Version,

    [ValidateSet("all", "nsis", "msi", "none")]
    [string]$Bundles = "all",

    [string]$OutputDir,

    [switch]$SkipTests,

    [switch]$SkipCli,

    [switch]$InstallDeps,

    [switch]$CleanTarget,

    [switch]$PackageOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-Step {
    param([string]$Message)
    Write-Host ""
    Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Ok {
    param([string]$Message)
    Write-Host "    [ok] $Message" -ForegroundColor Green
}

function Write-WarnLine {
    param([string]$Message)
    Write-Host "    [warn] $Message" -ForegroundColor Yellow
}

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $false)][string[]]$Arguments = @()
    )
    $display = if ($Arguments.Count -gt 0) { "$FilePath $($Arguments -join ' ')" } else { $FilePath }
    Write-Host "    $ $display" -ForegroundColor DarkGray
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Command failed with exit code ${LASTEXITCODE}: $display"
    }
}

function Require-Command {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$Hint
    )
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if (-not $cmd) {
        throw "Required tool '$Name' was not found on PATH. $Hint"
    }
    return $cmd.Source
}

function Read-TextFile {
    param([string]$Path)
    return [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
}

function Write-TextFile {
    param([string]$Path, [string]$Content)
    [System.IO.File]::WriteAllText($Path, $Content, $Utf8NoBom)
}

function Get-JsonVersion {
    param([string]$Path)
    $obj = (Read-TextFile $Path) | ConvertFrom-Json
    return [string]$obj.version
}

function Get-CargoVersion {
    param([string]$Path)
    $content = Read-TextFile $Path
    $m = [regex]::Match($content, '(?m)^version\s*=\s*"([^"]+)"')
    if (-not $m.Success) {
        throw "Could not find package version in $Path"
    }
    return $m.Groups[1].Value
}

function Set-JsonVersion {
    param([string]$Path, [string]$NewVersion)
    $content = Read-TextFile $Path
    $regex = [regex]'(?m)^(\s*"version"\s*:\s*")([^"]+)(")'
    if (-not $regex.IsMatch($content)) {
        throw "Could not find `"version`" field in $Path"
    }
    $updated = $regex.Replace($content, "`${1}$NewVersion`${3}", 1)
    Write-TextFile -Path $Path -Content $updated
}

function Set-CargoVersion {
    param([string]$Path, [string]$NewVersion)
    $content = Read-TextFile $Path
    $regex = [regex]'(?m)^(version\s*=\s*")([^"]+)(")'
    if (-not $regex.IsMatch($content)) {
        throw "Could not find version field in $Path"
    }
    $updated = $regex.Replace($content, "`${1}$NewVersion`${3}", 1)
    Write-TextFile -Path $Path -Content $updated
}

function Get-ManifestVersions {
    param([string]$Root)
    return [ordered]@{
        "package.json"                  = Get-JsonVersion (Join-Path $Root "package.json")
        "src-tauri/tauri.conf.json"     = Get-JsonVersion (Join-Path (Join-Path $Root "src-tauri") "tauri.conf.json")
        "src-tauri/Cargo.toml"          = Get-CargoVersion (Join-Path (Join-Path $Root "src-tauri") "Cargo.toml")
        "crates/arkiv-core/Cargo.toml"  = Get-CargoVersion (Join-Path (Join-Path (Join-Path $Root "crates") "arkiv-core") "Cargo.toml")
        "crates/arkiv-cli/Cargo.toml"   = Get-CargoVersion (Join-Path (Join-Path (Join-Path $Root "crates") "arkiv-cli") "Cargo.toml")
    }
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$StartTime = Get-Date

Push-Location $RepoRoot
try {
    # 1. Preflight toolchain checks
    Write-Step "Checking Windows build prerequisites"

    if ($env:OS -ne "Windows_NT") {
        throw "This script creates Windows .exe releases and must be run on Windows."
    }

    $nodePath  = Require-Command "node"  "Install Node.js 18+ from https://nodejs.org/"
    $npmPath   = Require-Command "npm"   "Install Node.js 18+ from https://nodejs.org/"
    $npxPath   = Require-Command "npx"   "Install Node.js 18+ from https://nodejs.org/"
    $cargoPath = Require-Command "cargo" "Install Rust via https://rustup.rs/ (x86_64-pc-windows-msvc)."
    $rustcPath = Require-Command "rustc" "Install Rust via https://rustup.rs/ (x86_64-pc-windows-msvc)."
    $perlPath  = Require-Command "perl"  "SQLCipher/OpenSSL requires Perl on PATH (e.g. Strawberry Perl)."

    $nodeVer  = (& $nodePath -v).Trim()
    $rustcVer = (& $rustcPath --version).Trim()
    Write-Ok "Node: $nodeVer ($nodePath)"
    Write-Ok "Rust: $rustcVer ($rustcPath)"
    Write-Ok "Perl: $perlPath"

    $nasmCmd = Get-Command "nasm" -ErrorAction SilentlyContinue
    if (-not $nasmCmd) {
        Write-WarnLine "nasm not found on PATH (optional; install from https://www.nasm.us/ if vendored OpenSSL requests it)."
    }

    # 2. Version bump or consistency check
    if ($Version) {
        if ($Version -notmatch '^\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?$') {
            throw "Invalid -Version '$Version'. Expected semantic version like 0.2.0 or 0.3.0-rc.1."
        }
        Write-Step "Updating version to $Version across all manifests"
        Set-JsonVersion  -Path (Join-Path $RepoRoot "package.json") -NewVersion $Version
        Set-JsonVersion  -Path (Join-Path (Join-Path $RepoRoot "src-tauri") "tauri.conf.json") -NewVersion $Version
        Set-CargoVersion -Path (Join-Path (Join-Path $RepoRoot "src-tauri") "Cargo.toml") -NewVersion $Version
        Set-CargoVersion -Path (Join-Path (Join-Path (Join-Path $RepoRoot "crates") "arkiv-core") "Cargo.toml") -NewVersion $Version
        Set-CargoVersion -Path (Join-Path (Join-Path (Join-Path $RepoRoot "crates") "arkiv-cli") "Cargo.toml") -NewVersion $Version

        Invoke-Checked $cargoPath @("update", "--workspace", "--offline")
        Write-Ok "Manifests and Cargo.lock updated to $Version"
    }

    Write-Step "Verifying manifest versions"
    $versions = Get-ManifestVersions -Root $RepoRoot
    $ReleaseVersion = $versions["package.json"]
    $mismatches = @()
    foreach ($entry in $versions.GetEnumerator()) {
        if ($entry.Value -ne $ReleaseVersion) {
            $mismatches += "$($entry.Key) = $($entry.Value) (expected $ReleaseVersion)"
        }
    }
    if ($mismatches.Count -gt 0) {
        throw "Version mismatch detected:`n  - $($mismatches -join "`n  - ")`nRun again with -Version <x.y.z> to align all manifests."
    }
    Write-Ok "All 5 manifests match version $ReleaseVersion"

    $TargetReleaseDir = Join-Path (Join-Path $RepoRoot "target") "release"
    $GuiExe = Join-Path $TargetReleaseDir "arkiv.exe"
    $CliExe = $null

    if (-not $PackageOnly) {
        # 3. Node dependencies
        $nodeModulesDir = Join-Path $RepoRoot "node_modules"
        if ($InstallDeps -or -not (Test-Path $nodeModulesDir)) {
            Write-Step "Installing frontend dependencies"
            if (Test-Path (Join-Path $RepoRoot "package-lock.json")) {
                Invoke-Checked $npmPath @("ci")
            } else {
                Invoke-Checked $npmPath @("install")
            }
        }

        # 4. Verification tests
        if (-not $SkipTests) {
            Write-Step "Running lint and unit tests"
            Invoke-Checked $npmPath @("run", "lint")
            Invoke-Checked $npmPath @("test")
            Invoke-Checked $cargoPath @("test", "-p", "arkiv-core", "-p", "arkiv-cli")
            Write-Ok "All lint and unit tests passed"
        } else {
            Write-WarnLine "Skipping lint and tests (-SkipTests)"
        }

        # 5. Optional clean
        if ($CleanTarget) {
            Write-Step "Cleaning previous release Cargo artifacts"
            Invoke-Checked $cargoPath @("clean", "--release")
        }

        # 6. Build Tauri desktop .exe and installers
        Write-Step "Building Arkiv desktop release (bundles: $Bundles)"
        $tauriArgs = @("tauri", "build", "--ci")
        switch ($Bundles) {
            "all"  { }
            "nsis" { $tauriArgs += @("--bundles", "nsis") }
            "msi"  { $tauriArgs += @("--bundles", "msi") }
            "none" { $tauriArgs += @("--no-bundle") }
        }
        Invoke-Checked $npxPath $tauriArgs

        if (-not (Test-Path $GuiExe)) {
            throw "Expected desktop executable not found at $GuiExe"
        }
        Write-Ok "Built desktop executable: $GuiExe"

        # 7. Build CLI .exe
        if (-not $SkipCli) {
            Write-Step "Building arkiv-cli release executable"
            Invoke-Checked $cargoPath @("build", "--release", "-p", "arkiv-cli")
            $CliExe = Join-Path $TargetReleaseDir "arkiv-cli.exe"
            if (-not (Test-Path $CliExe)) {
                throw "Expected CLI executable not found at $CliExe"
            }
            Write-Ok "Built CLI executable: $CliExe"
        } else {
            Write-WarnLine "Skipping arkiv-cli.exe build (-SkipCli)"
        }
    } else {
        Write-WarnLine "Packaging existing binaries from $TargetReleaseDir (-PackageOnly)"
        if (-not (Test-Path $GuiExe)) {
            throw "Expected desktop executable not found at $GuiExe. Build first or omit -PackageOnly."
        }
        if (-not $SkipCli) {
            $candidateCli = Join-Path $TargetReleaseDir "arkiv-cli.exe"
            if (Test-Path $candidateCli) {
                $CliExe = $candidateCli
            } else {
                Write-WarnLine "arkiv-cli.exe not found in $TargetReleaseDir; skipping CLI artifact."
            }
        }
    }

    # 8. Stage and package release artifacts
    Write-Step "Packaging release artifacts"
    if (-not $OutputDir) {
        $OutputDir = Join-Path (Join-Path $RepoRoot "release") "v$ReleaseVersion"
    } elseif (-not [System.IO.Path]::IsPathRooted($OutputDir)) {
        $OutputDir = Join-Path $RepoRoot $OutputDir
    }

    if (Test-Path $OutputDir) {
        Remove-Item -Path $OutputDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null

    $Artifacts = New-Object System.Collections.Generic.List[string]

    # Standalone GUI .exe
    $StandaloneGuiOut = Join-Path $OutputDir "Arkiv_${ReleaseVersion}_x64.exe"
    Copy-Item -Path $GuiExe -Destination $StandaloneGuiOut -Force
    $Artifacts.Add($StandaloneGuiOut)

    # Standalone CLI .exe
    if ($CliExe) {
        $StandaloneCliOut = Join-Path $OutputDir "arkiv-cli_${ReleaseVersion}_x64.exe"
        Copy-Item -Path $CliExe -Destination $StandaloneCliOut -Force
        $Artifacts.Add($StandaloneCliOut)
    }

    # NSIS installer (.exe)
    $BundleDir = Join-Path $TargetReleaseDir "bundle"
    if ($Bundles -eq "all" -or $Bundles -eq "nsis") {
        $NsisDir = Join-Path $BundleDir "nsis"
        $NsisFiles = @(Get-ChildItem -Path $NsisDir -Filter "*${ReleaseVersion}*.exe" -File -ErrorAction SilentlyContinue)
        if ($NsisFiles.Count -eq 0) {
            throw "No NSIS setup .exe matching version $ReleaseVersion found in $NsisDir"
        }
        foreach ($f in $NsisFiles) {
            $dest = Join-Path $OutputDir $f.Name
            Copy-Item -Path $f.FullName -Destination $dest -Force
            $Artifacts.Add($dest)
        }
    }

    # MSI installer (.msi)
    if ($Bundles -eq "all" -or $Bundles -eq "msi") {
        $MsiDir = Join-Path $BundleDir "msi"
        $MsiFiles = @(Get-ChildItem -Path $MsiDir -Filter "*${ReleaseVersion}*.msi" -File -ErrorAction SilentlyContinue)
        if ($MsiFiles.Count -eq 0) {
            throw "No MSI installer matching version $ReleaseVersion found in $MsiDir"
        }
        foreach ($f in $MsiFiles) {
            $dest = Join-Path $OutputDir $f.Name
            Copy-Item -Path $f.FullName -Destination $dest -Force
            $Artifacts.Add($dest)
        }
    }

    # Portable ZIP (arkiv.exe + portable.txt + optional arkiv-cli.exe)
    $PortableStage = Join-Path $OutputDir "_portable_stage"
    $PortableRoot  = Join-Path $PortableStage "Arkiv"
    New-Item -ItemType Directory -Path $PortableRoot -Force | Out-Null
    try {
        Copy-Item -Path $GuiExe -Destination (Join-Path $PortableRoot "arkiv.exe") -Force
        Write-TextFile -Path (Join-Path $PortableRoot "portable.txt") -Content ""
        if ($CliExe) {
            Copy-Item -Path $CliExe -Destination (Join-Path $PortableRoot "arkiv-cli.exe") -Force
        }

        $PortableZip = Join-Path $OutputDir "Arkiv_${ReleaseVersion}_x64-portable.zip"
        if (Test-Path $PortableZip) {
            Remove-Item -Path $PortableZip -Force
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $PortableStage,
            $PortableZip,
            [System.IO.Compression.CompressionLevel]::Optimal,
            $false
        )
        $Artifacts.Add($PortableZip)
    } finally {
        if (Test-Path $PortableStage) {
            Remove-Item -Path $PortableStage -Recurse -Force
        }
    }

    # Generate SHA256SUMS.txt
    $ChecksumLines = New-Object System.Collections.Generic.List[string]
    foreach ($artifact in ($Artifacts | Sort-Object)) {
        $hash = (Get-FileHash -Path $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
        $name = [System.IO.Path]::GetFileName($artifact)
        $ChecksumLines.Add("$hash  $name")
    }
    $ChecksumsFile = Join-Path $OutputDir "SHA256SUMS.txt"
    Write-TextFile -Path $ChecksumsFile -Content (($ChecksumLines -join "`n") + "`n")

    # 9. Summary
    $Elapsed = (Get-Date) - $StartTime
    Write-Step ("Release v{0} ready in {1:mm}m {1:ss}s" -f $ReleaseVersion, $Elapsed)
    Write-Host "    Output folder: $OutputDir" -ForegroundColor White
    Write-Host ""
    Get-ChildItem -Path $OutputDir -File | Sort-Object Name | ForEach-Object {
        $sizeMb = [math]::Round($_.Length / 1MB, 2)
        Write-Host ("    {0,-42} {1,8:N2} MB" -f $_.Name, $sizeMb) -ForegroundColor Gray
    }
    Write-Host ""
}
finally {
    Pop-Location
}
