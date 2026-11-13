param([switch]$ServerOnly)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
node (Join-Path $PSScriptRoot 'prepare-content.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Failed to prepare published character resources.' }
$config = Get-Content -LiteralPath (Join-Path $projectRoot 'apps/desktop/src-tauri/tauri.conf.json') -Raw | ConvertFrom-Json
$version = $config.version
$utf8 = New-Object System.Text.UTF8Encoding($false)

# Server deployments retain existing installers and updater metadata.
if (!$ServerOnly) {
    $installerName = "TwoGether_${version}_x64-setup.exe"
    $installerPath = Join-Path $projectRoot "apps/desktop/src-tauri/target/release/bundle/nsis/$installerName"
    if (!(Test-Path -LiteralPath $installerPath) -or !(Test-Path -LiteralPath "$installerPath.sig")) {
        throw 'Build the signed Windows NSIS installer before packaging.'
    }
    $downloads = Join-Path $projectRoot 'apps/say/downloads'
    New-Item -ItemType Directory -Path $downloads -Force | Out-Null
    Copy-Item -LiteralPath $installerPath -Destination $downloads -Force
    Copy-Item -LiteralPath "$installerPath.sig" -Destination $downloads -Force
    $manifest = [ordered]@{
        version = $version
        notes = '支持在线同步角色与动作、离线使用；完善版本更新和安装说明。'
        pub_date = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        platforms = @{
            'windows-x86_64' = @{
                url = "https://twogether.dacongya.cn/downloads/$installerName"
                signature = (Get-Content -LiteralPath "$installerPath.sig" -Raw).Trim()
            }
        }
    }
    [System.IO.File]::WriteAllText((Join-Path $downloads 'latest.json'), ($manifest | ConvertTo-Json -Depth 5) + "`n", $utf8)
}

$releaseDir = Join-Path (Split-Path -Parent $projectRoot) 'twoGether-releases'
New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
$archivePath = Join-Path $releaseDir "TwoGether_${version}_baota_$(Get-Date -Format 'yyyyMMdd-HHmmss').zip"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [System.IO.Compression.ZipFile]::Open($archivePath, [System.IO.Compression.ZipArchiveMode]::Create)
$excludedDirs = @('node_modules', '.git', 'dist', 'dist-ssr', 'target', 'gen', 'releases', 'admin-data', '.pnpm-store', '.cache', '.turbo', '.idea', '.vscode', 'logs', 'coverage', 'tmp', 'temp', 'WixTools')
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
        if ($item.Name -like '.env*' -and $item.Name -ne '.env.example' -and $relativePath -notin @('apps/desktop/.env.production', 'apps/desktop/.env.development')) { continue }
        if ($item.Name -like '.tauri-updater.key*' -or $item.Name -match '\.(log|pdb|tsbuildinfo)$' -or $item.Name -in @('.DS_Store', 'Thumbs.db', 'Desktop.ini')) { continue }
        if ($item.Extension -eq '.sh') {
            $writer = [System.IO.StreamWriter]::new($archive.CreateEntry($relativePath, [System.IO.Compression.CompressionLevel]::Optimal).Open(), $utf8)
            try { $writer.Write([System.IO.File]::ReadAllText($item.FullName).Replace("`r`n", "`n")) } finally { $writer.Dispose() }
        } else {
            [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $item.FullName, $relativePath, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
        $script:entryCount += 1
    }
}

try { Add-ProjectDirectory $projectRoot } finally { $archive.Dispose() }
$hash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
[System.IO.File]::WriteAllText("$archivePath.sha256", "$hash  $([System.IO.Path]::GetFileName($archivePath))`n", $utf8)
[pscustomobject]@{ Archive = $archivePath; Files = $script:entryCount; SizeMB = [math]::Round((Get-Item -LiteralPath $archivePath).Length / 1MB, 2); SHA256 = $hash }
