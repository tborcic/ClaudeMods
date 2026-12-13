# Installs every mod in this folder for all Claude Code sessions of the current user.
#
#   .\install.ps1              install, or update after a git pull
#   .\install.ps1 -Live        load the mods straight from this folder, for working on them
#   .\install.ps1 -Uninstall   remove the mods and the setting
#
# The mods are copied to <config>/claudemods (not with -Live), and that list of folders
# is written to env.CLAUDE_CODE_PLUGIN_DIRS in <config>/settings.json, together with
# env.CLAUDE_CODE_PLUGIN_DIR_WATCH=1 so a changed mod reloads without a restart.
# <config> is CLAUDE_CONFIG_DIR when it is set, else ~/.claude. Works in Windows PowerShell 5.1 and PowerShell 7.
param([switch]$Uninstall, [switch]$Live)

$ErrorActionPreference = 'Stop'
$name = 'CLAUDE_CODE_PLUGIN_DIRS'
$watch = 'CLAUDE_CODE_PLUGIN_DIR_WATCH'
$separator = [IO.Path]::PathSeparator

$config = $env:CLAUDE_CONFIG_DIR
if (-not $config) { $config = Join-Path $HOME '.claude' }
$config = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($config)
$target = Join-Path $config 'claudemods'
$settingsFile = Join-Path $config 'settings.json'

$mods = @()
if (-not $Uninstall) {
    $mods = @(Get-ChildItem -LiteralPath $PSScriptRoot -Directory |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName '.claude-plugin/plugin.json') })
    if ($mods.Count -eq 0) { throw "No mods found next to this script ($PSScriptRoot)." }
}

# Read the settings before touching anything, so a broken file stops the run early.
$settings = $null
if (Test-Path -LiteralPath $settingsFile) {
    $raw = [IO.File]::ReadAllText($settingsFile)
    if ($raw.Trim()) {
        # Checked on the text: PowerShell 7 unwraps a one-item array into its item.
        if (-not $raw.TrimStart().StartsWith('{')) { throw "$settingsFile does not hold a JSON object, so nothing was changed." }
        # Newer PowerShell would turn date strings into dates and rewrite them.
        $parse = @{}
        if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) { $parse.DateKind = 'String' }
        try { $settings = $raw | ConvertFrom-Json @parse }
        catch { throw "$settingsFile is not valid JSON, so nothing was changed. $($_.Exception.Message)" }
    }
}
if ($null -eq $settings) { $settings = New-Object psobject }
$envProperty = $settings.PSObject.Properties['env']
if ($envProperty -and $null -ne $envProperty.Value -and $envProperty.Value -isnot [Management.Automation.PSCustomObject]) {
    throw "`"env`" in $settingsFile is not an object, so nothing was changed."
}

# Copies one mod over its earlier copy. Files are updated in place, because a
# running session stops watching a folder that is deleted and made again.
function Copy-Mod($from, $to) {
    $wanted = @(Get-Item -LiteralPath (Join-Path $from '.claude-plugin/plugin.json') -Force)
    foreach ($part in 'hooks', 'types') {
        $dir = Join-Path $from $part
        if (Test-Path -LiteralPath $dir) { $wanted += @(Get-ChildItem -LiteralPath $dir -Recurse -File -Force) }
    }
    $keep = @{}
    foreach ($file in $wanted) {
        $copy = Join-Path $to $file.FullName.Substring($from.Length + 1)
        $keep[$copy] = $true
        New-Item -ItemType Directory -Force (Split-Path $copy) | Out-Null
        if ((Test-Path -LiteralPath $copy) -and
            (Get-FileHash -LiteralPath $copy).Hash -eq (Get-FileHash -LiteralPath $file.FullName).Hash) { continue }
        Copy-Item -LiteralPath $file.FullName $copy -Force
    }
    foreach ($part in 'hooks', 'types') {
        $dir = Join-Path $to $part
        if (Test-Path -LiteralPath $dir) {
            Get-ChildItem -LiteralPath $dir -Recurse -File -Force |
                Where-Object { -not $keep.ContainsKey($_.FullName) } |
                ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force }
        }
    }
}

# The target folder belongs to this script: copies it no longer needs are removed.
if (Test-Path -LiteralPath $target) {
    if ($Uninstall -or $Live) { Remove-Item -LiteralPath $target -Recurse -Force }
    else {
        Get-ChildItem -LiteralPath $target -Directory |
            Where-Object { $mods.Name -notcontains $_.Name } |
            ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }
    }
}

$installed = @()
foreach ($mod in $mods) {
    if ($Live) { $dest = $mod.FullName }
    else {
        $dest = Join-Path $target $mod.Name
        Copy-Mod $mod.FullName $dest
    }
    $installed += $dest
    Write-Host "Installed $($mod.Name)"
}

# Keep folders other people or tools added; replace only the ones under our target
# or under this folder (an earlier -Live run).
if ($null -eq $settings.env) {
    $settings | Add-Member -NotePropertyName env -NotePropertyValue (New-Object psobject) -Force
}
$old = ''
if ($settings.env.PSObject.Properties[$name]) { $old = [string]$settings.env.$name }
$ours = @($target, $PSScriptRoot) | ForEach-Object { $_.Replace('\', '/').TrimEnd('/') + '/' }
$kept = @($old.Split($separator) | Where-Object {
    $entry = $_.Replace('\', '/')
    $_ -and -not @($ours | Where-Object { $entry.StartsWith($_, [StringComparison]::OrdinalIgnoreCase) }).Count
})
$value = (@($kept) + @($installed)) -join $separator

$oldWatch = ''
if ($settings.env.PSObject.Properties[$watch]) { $oldWatch = [string]$settings.env.$watch }
# Uninstalling leaves the watch switch alone while other plugin folders still use it.
$newWatch = '1'
if ($Uninstall -and -not $value) { $newWatch = '' }

if ($value -cne $old -or $newWatch -cne $oldWatch) {
    if ($value) { $settings.env | Add-Member -NotePropertyName $name -NotePropertyValue $value -Force }
    else { $settings.env.PSObject.Properties.Remove($name) }
    if ($newWatch) { $settings.env | Add-Member -NotePropertyName $watch -NotePropertyValue $newWatch -Force }
    else { $settings.env.PSObject.Properties.Remove($watch) }
    if (@($settings.env.PSObject.Properties).Count -eq 0) { $settings.PSObject.Properties.Remove('env') }

    New-Item -ItemType Directory -Force $config | Out-Null
    if (Test-Path -LiteralPath $settingsFile) {
        Copy-Item -LiteralPath $settingsFile "$settingsFile.bak" -Force
        Write-Host "Backed up the old settings to $settingsFile.bak"
    }
    $json = $settings | ConvertTo-Json -Depth 100
    [IO.File]::WriteAllText($settingsFile, $json + "`n", (New-Object Text.UTF8Encoding $false))
    Write-Host "Updated $settingsFile"
}

if ($Uninstall) { Write-Host 'Mods removed. Restart Claude Code.' }
elseif ($value -cne $old -or $newWatch -cne $oldWatch) { Write-Host "$($installed.Count) mods installed. Restart Claude Code once; later changes reload by themselves." }
else { Write-Host "$($installed.Count) mods installed. A running session reloads the ones that changed; no restart needed." }
