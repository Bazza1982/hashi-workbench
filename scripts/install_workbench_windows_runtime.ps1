[CmdletBinding()]
param(
    [string]$ManifestPath = (Join-Path (Split-Path -Parent $PSScriptRoot) "packaging\windows\node-runtime.json"),
    [string]$RuntimeRoot = "C:\ProgramData\HASHIWorkbenchV2"
)

$ErrorActionPreference = "Stop"
$ManifestPath = [IO.Path]::GetFullPath($ManifestPath)
$RuntimeRoot = [IO.Path]::GetFullPath($RuntimeRoot)
$manifest = Get-Content -Raw -LiteralPath $ManifestPath | ConvertFrom-Json
if ($manifest.schema_version -ne 1 -or $manifest.node_version -notmatch "^\d+\.\d+\.\d+$") {
    throw "Unsupported Workbench Node runtime manifest."
}
if ($manifest.sha256 -notmatch "^[a-fA-F0-9]{64}$") {
    throw "Workbench Node runtime manifest has an invalid SHA256."
}
$runtimeDir = Join-Path $RuntimeRoot "runtime"
$destination = Join-Path $runtimeDir ([string]$manifest.extracted_directory)
$nodeExe = Join-Path $destination ([string]$manifest.executable)
$expectedVersion = "v$($manifest.node_version)"

function Test-InstalledRuntime {
    if (-not (Test-Path -LiteralPath $nodeExe -PathType Leaf)) { return $false }
    # Verify the Authenticode signature before executing the installed binary.
    # A tampered or unsigned runtime must be treated as requiring repair and is
    # never executed merely to decide whether it needs replacement.
    $signature = Get-AuthenticodeSignature -LiteralPath $nodeExe
    if ($signature.Status -ne [Management.Automation.SignatureStatus]::Valid) { return $false }
    $actualVersion = [string](& $nodeExe --version)
    if ($LASTEXITCODE -ne 0 -or $actualVersion.Trim() -ne $expectedVersion) { return $false }
    return $true
}

New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null
if (Test-InstalledRuntime) {
    [pscustomobject]@{
        status = "already_installed"
        version = $expectedVersion
        node_exe = $nodeExe
        signer = (Get-AuthenticodeSignature -LiteralPath $nodeExe).SignerCertificate.Subject
    } | ConvertTo-Json -Compress
    exit 0
}

$staging = Join-Path $RuntimeRoot ("staging\node-runtime-" + [guid]::NewGuid().ToString("N"))
$archive = Join-Path $staging ([string]$manifest.archive)
try {
    New-Item -ItemType Directory -Force -Path $staging | Out-Null
    Invoke-WebRequest -UseBasicParsing -Uri ([string]$manifest.url) -OutFile $archive
    $actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
    if ($actualHash -ne ([string]$manifest.sha256).ToUpperInvariant()) {
        throw "Downloaded Node runtime SHA256 does not match the release manifest."
    }
    Expand-Archive -LiteralPath $archive -DestinationPath $staging
    $extracted = Join-Path $staging ([string]$manifest.extracted_directory)
    $candidateNode = Join-Path $extracted ([string]$manifest.executable)
    if (-not (Test-Path -LiteralPath $candidateNode -PathType Leaf)) {
        throw "Downloaded Node runtime does not contain node.exe."
    }
    $actualVersion = [string](& $candidateNode --version)
    if ($LASTEXITCODE -ne 0 -or $actualVersion.Trim() -ne $expectedVersion) {
        throw "Downloaded Node runtime version is $($actualVersion.Trim()); expected $expectedVersion."
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $candidateNode
    if ($signature.Status -ne [Management.Automation.SignatureStatus]::Valid) {
        throw "Downloaded Node runtime signature is not valid: $($signature.Status)"
    }
    $replacedRuntimeBackup = $null
    try {
        if (Test-Path -LiteralPath $destination) {
            $replacedRuntimeBackup = Join-Path (Split-Path -Parent $destination) (([string]$manifest.extracted_directory) + ".replaced-" + [guid]::NewGuid().ToString("N"))
            Rename-Item -LiteralPath $destination -NewName (Split-Path -Leaf $replacedRuntimeBackup)
        }
        Move-Item -LiteralPath $extracted -Destination $destination
        $installedVersion = [string](& $nodeExe --version)
        if ($LASTEXITCODE -ne 0 -or $installedVersion.Trim() -ne $expectedVersion) {
            throw "Installed Node runtime version is $($installedVersion.Trim()); expected $expectedVersion."
        }
        $installedSignature = Get-AuthenticodeSignature -LiteralPath $nodeExe
        if ($installedSignature.Status -ne [Management.Automation.SignatureStatus]::Valid) {
            throw "Installed Node runtime signature is not valid: $($installedSignature.Status)"
        }
        if ($replacedRuntimeBackup) {
            Remove-Item -LiteralPath $replacedRuntimeBackup -Recurse -Force -ErrorAction SilentlyContinue
            $replacedRuntimeBackup = $null
        }
    } catch {
        if ($replacedRuntimeBackup -and (Test-Path -LiteralPath $replacedRuntimeBackup)) {
            if (Test-Path -LiteralPath $destination) {
                Remove-Item -LiteralPath $destination -Recurse -Force -ErrorAction SilentlyContinue
            }
            Rename-Item -LiteralPath $replacedRuntimeBackup -NewName (Split-Path -Leaf $destination)
        }
        throw
    }
    [pscustomobject]@{
        status = "installed"
        version = $expectedVersion
        node_exe = $nodeExe
        archive_sha256 = $actualHash
        signer = $signature.SignerCertificate.Subject
    } | ConvertTo-Json -Compress
} finally {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
}
