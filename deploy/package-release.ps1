$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
node (Join-Path $PSScriptRoot 'prepare-content.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Failed to prepare published character resources.' }
$config = Get-Content -LiteralPath (Join-Path $projectRoot 'apps/desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version = $config.version
$installerName = "TwoGether_${version}_x64-setup.exe"
$installerPath = Join-Path $projectRoot "apps/desktop/src-tauri/target/release/bundle/nsis/$installerName"
if (!(Test-Path -LiteralPath $installerPath) -or !(Test-Path -LiteralPath "$installerPath.sig")) {
    throw 'Build the signed Windows NSIS installer before packaging.'
}

# Publish the installer and its signature alongside the static web page.
$downloads = Join-Path $projectRoot 'apps/say/downloads'
New-Item -ItemType Directory -Path $downloads -Force | Out-Null
Copy-Item -LiteralPath $installerPath -Destination $downloads -Force
Copy-Item -LiteralPath "$installerPath.sig" -Destination $downloads -Force
$manifest = [ordered]@{
    version = $version
    notes = 'Administrator character and action publishing, offline resource cache, signed installer publishing and editable installation instructions.'
    pub_date = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
    platforms = @{
        'windows-x86_64' = @{
            url = "https://twogether.dacongya.cn/downloads/$installerName"
            signature = (Get-Content -LiteralPath "$installerPath.sig" -Raw).Trim()
        }
    }
}
$utf8 = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText((Join-Path $downloads 'latest.json'), ($manifest | ConvertTo-Json -Depth 5) + "`n", $utf8)

$releaseDir = Join-Path $projectRoot 'releases'
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
$archivePath = Join-Path $releaseDir "TwoGether_${version}_baota_$(Get-Date -Format 'yyyyMMdd-HHmmss').zip"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::Open($archivePath, [System.IO.Compression.ZipArchiveMode]::Create)
$excludedDirs = @('node_modules', '.git', 'target', 'gen', 'releases', 'admin-data', '.pnpm-store', '.cache', '.turbo', '.idea', '.vscode', 'logs', 'coverage', 'tmp', 'temp', 'WixTools')
$script:entryCount = 0

# Walk only useful project files; never descend into dependencies or build caches.
function Add-ProjectDirectory([string]$directory) {
    foreach ($item in Get-ChildItem -LiteralPath $directory -Force) {
        if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }
        if ($item.PSIsContainer) {
            if ($item.Name -notin $excludedDirs) { Add-ProjectDirectory $item.FullName }
            continue
        }
        $relativePath = $item.FullName.Substring($projectRoot.Length + 1).Replace('\', '/')
        if ($item.Name -like '.env*' -and $item.Name -ne '.env.example' -and $relativePath -ne 'apps/desktop/.env.production') { continue }
        if ($item.Name -like '.tauri-updater.key*' -or $item.Name -match '\.(log|pdb|tsbuildinfo)$' -or $item.Name -in @('.DS_Store', 'Thumbs.db', 'Desktop.ini')) { continue }
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $item.FullName, $relativePath, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        $script:entryCount += 1
    }
}

try { Add-ProjectDirectory $projectRoot } finally { $archive.Dispose() }
$hash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText("$archivePath.sha256", "$hash  $([System.IO.Path]::GetFileName($archivePath))`n", $utf8)
[pscustomobject]@{ Archive = $archivePath; Files = $script:entryCount; SizeMB = [math]::Round((Get-Item -LiteralPath $archivePath).Length / 1MB, 2); SHA256 = $hash }
