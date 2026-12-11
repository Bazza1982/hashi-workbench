param(
    [Parameter(Mandatory=$true)][string]$Source,
    [Parameter(Mandatory=$true)][string]$Runtime,
    [Parameter(Mandatory=$true)][string]$Digest,
    [string]$Root = (Join-Path $env:ProgramData 'HASHIWorkbenchStandalone')
)
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)) { exit 10 }
if ($Digest -notmatch '^[a-f0-9]{32}$') { throw 'Invalid desktop runtime digest.' }
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$adminSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$root = $Root

# The ACL cmdlets (Get-Acl / Set-Acl) live in Microsoft.PowerShell.Security.
# Their autoload is not reliable in every host — the Windows smoke job failed
# with "The 'Set-Acl' command was found in the module 'Microsoft.PowerShell.Security',
# but the module could not be loaded (CouldNotAutoloadMatchingModule)" — so the
# protected directory is read and written through the .NET ACL API, which needs
# no module at all. If that path is unavailable the cmdlet is tried after an
# explicit Import-Module, and both failures are reported with the path and the
# underlying reason instead of a bare CommandNotFoundException.
function Get-PathDirectorySecurity([string]$Path) {
    try {
        return [IO.DirectoryInfo]::new($Path).GetAccessControl()
    } catch {
        $dotnetError = $_.Exception.Message
    }
    try {
        Import-Module -Name Microsoft.PowerShell.Security -ErrorAction Stop
        return Get-Acl -LiteralPath $Path
    } catch {
        throw "Could not read the directory ACL for '$Path'. The .NET ACL API failed ($dotnetError) and Get-Acl is unavailable ($($_.Exception.Message))."
    }
}

function Set-PathDirectorySecurity([string]$Path, $Acl) {
    try {
        [IO.DirectoryInfo]::new($Path).SetAccessControl($Acl)
        return
    } catch {
        $dotnetError = $_.Exception.Message
    }
    try {
        Import-Module -Name Microsoft.PowerShell.Security -ErrorAction Stop
        Set-Acl -LiteralPath $Path -AclObject $Acl
    } catch {
        throw "Could not apply the protected directory ACL to '$Path'. The .NET ACL API failed ($dotnetError) and Set-Acl is unavailable ($($_.Exception.Message))."
    }
}

function Protect-Directory([string]$Path) {
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($adminSid)
    $inherit = [Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
    foreach ($sid in @($systemSid,$adminSid)) {
        $rule = [Security.AccessControl.FileSystemAccessRule]::new(
            $sid, [Security.AccessControl.FileSystemRights]::FullControl, $inherit,
            [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow)
        $acl.AddAccessRule($rule)
    }
    Set-PathDirectorySecurity -Path $Path -Acl $acl
}

function Assert-Protected([string]$Path) {
    if (([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Desktop runtime path is a reparse point.' }
    $acl = Get-PathDirectorySecurity -Path $Path
    if (-not $acl.AreAccessRulesProtected) { throw 'Desktop runtime directory inherits permissions.' }
    $owner = ([Security.Principal.NTAccount]::new($acl.Owner)).Translate([Security.Principal.SecurityIdentifier]).Value
    if ($owner -notin @($systemSid.Value,$adminSid.Value)) { throw 'Desktop runtime owner is not trusted.' }
    $allowed = @()
    foreach ($rule in $acl.Access) {
        if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
        $sid = $rule.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value
        if ($sid -notin @($systemSid.Value,$adminSid.Value)) { throw 'Desktop runtime ACL includes an untrusted principal.' }
        $allowed += $sid
    }
    if ($systemSid.Value -notin $allowed -or $adminSid.Value -notin $allowed) { throw 'Desktop runtime ACL is incomplete.' }
}
if (-not (Test-Path -LiteralPath $root)) {
    New-Item -ItemType Directory -Path $root | Out-Null
    Protect-Directory $root
}
Assert-Protected $root
$destination = Join-Path $root $Digest
# python314.dll is the interpreter itself; python.exe alone starts nothing.
$desktopRequiredArtifacts = @('host.exe','python-3.14.10\python.exe','python-3.14.10\python314.dll','standalone_desktop\worker.py','python-3.14.10\Lib\site-packages\av-16.1.0.dist-info\METADATA')

function Test-DesktopRuntimeComplete([string]$Path) {
    $ready = Join-Path $Path 'ready.json'
    if (-not (Test-Path -LiteralPath $ready -PathType Leaf)) { return $false }
    try {
        $marker = Get-Content -Raw -LiteralPath $ready | ConvertFrom-Json
        if (-not $marker -or [string]$marker.source -ne $Digest) { return $false }
    } catch {
        return $false
    }
    foreach ($required in $desktopRequiredArtifacts) {
        if (-not (Test-Path -LiteralPath (Join-Path $Path $required) -PathType Leaf)) { return $false }
    }
    return $true
}

$hadExisting = $false
if (Test-Path -LiteralPath $destination) {
    Assert-Protected $destination
    if (Test-DesktopRuntimeComplete $destination) { exit 0 }
    Write-Warning "Existing desktop runtime is incomplete; the previous directory is retained until the replacement is verified."
    $hadExisting = $true
}
$temporary = Join-Path $root ($Digest + '-staging-' + [Guid]::NewGuid().ToString('N'))
$backup = $null
try {
    New-Item -ItemType Directory -Path $temporary | Out-Null
    Protect-Directory $temporary
    Copy-Item -Path (Join-Path $Runtime '*') -Destination $temporary -Recurse
    $targetSource = Join-Path $temporary 'standalone_desktop'
    New-Item -ItemType Directory -Path $targetSource | Out-Null
    Get-ChildItem -LiteralPath $Source -File | Where-Object { $_.Extension -eq '.py' -or $_.Name -eq 'host.cs' } |
        Copy-Item -Destination $targetSource
    if (Get-ChildItem -LiteralPath $temporary -Recurse -Force | Where-Object { ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 } | Select-Object -First 1) {
        throw 'Desktop runtime contains a reparse point.'
    }
    foreach ($required in $desktopRequiredArtifacts) {
        if (-not (Test-Path -LiteralPath (Join-Path $temporary $required) -PathType Leaf)) { throw 'Desktop runtime artifact is incomplete.' }
    }
    $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        [string[]]$names = @(Get-ChildItem -LiteralPath $targetSource -File | ForEach-Object { $_.Name })
        [Array]::Sort($names, [StringComparer]::Ordinal)
        foreach ($name in $names) {
            $hash.AppendData([Text.Encoding]::UTF8.GetBytes($name))
            $hash.AppendData([byte[]]@(0))
            $hash.AppendData([IO.File]::ReadAllBytes((Join-Path $targetSource $name)))
        }
        $hash.AppendData([Text.Encoding]::UTF8.GetBytes('python-3.14.10|pillow-13.0.0|av-16.1.0'))
        $actual = [BitConverter]::ToString($hash.GetHashAndReset()).Replace('-','').ToLowerInvariant().Substring(0,32)
    } finally { $hash.Dispose() }
    if ($actual -ne $Digest) { throw 'Desktop runtime source changed during installation.' }
    Set-Content -LiteralPath (Join-Path $temporary 'ready.json') -Value ('{"source":"' + $Digest + '"}') -Encoding UTF8
    if (-not (Test-DesktopRuntimeComplete $temporary)) { throw 'Desktop runtime readiness marker verification failed.' }
    Assert-Protected $temporary
    if ($hadExisting) {
        $backup = Join-Path $root ($Digest + '-backup-' + [Guid]::NewGuid().ToString('N'))
        Rename-Item -LiteralPath $destination -NewName (Split-Path -Leaf $backup)
    }
    Move-Item -LiteralPath $temporary -Destination $destination
    $temporary = $null
    Assert-Protected $destination
    if (-not (Test-DesktopRuntimeComplete $destination)) { throw 'Installed desktop runtime failed final verification.' }
} catch {
    if ($temporary -and (Test-Path -LiteralPath $temporary)) { Remove-Item -LiteralPath $temporary -Recurse -Force }
    if ($backup -and (Test-Path -LiteralPath $backup)) {
        if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
        Rename-Item -LiteralPath $backup -NewName (Split-Path -Leaf $destination)
    } elseif (-not $hadExisting -and (Test-Path -LiteralPath $destination)) {
        Remove-Item -LiteralPath $destination -Recurse -Force
    }
    throw
}
# The install transaction has already committed (replacement installed and
# verified). Backup cleanup is best-effort and must never roll back the valid
# replacement, even if a partially failed deletion leaves the backup behind.
if ($backup -and (Test-Path -LiteralPath $backup)) {
    try {
        Remove-Item -LiteralPath $backup -Recurse -Force
    } catch {
        Write-Warning "Could not remove the previous desktop runtime backup at $backup; it can be cleaned up later."
    }
}
