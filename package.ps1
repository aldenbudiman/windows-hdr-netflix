# Builds the ready-made download for a GitHub release:
#   dist\windows-hdr-netflix-<version>.zip
# It holds the programs in bin\ plus everything install.ps1 needs, so people can install
# without Rust. Prints the zip's SHA-256 for the release notes.
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $ErrorActionPreference = 'Continue' # Cargo prints its progress on stderr
    cargo build --release
    $built = $LASTEXITCODE -eq 0
    $ErrorActionPreference = 'Stop'
    if (-not $built) { throw 'The build failed.' }

    $version = [regex]::Match((Get-Content Cargo.toml -Raw), '(?m)^version = "([^"]+)"').Groups[1].Value
    $name = "windows-hdr-netflix-$version"
    $dist = Join-Path $PSScriptRoot 'dist'
    $stage = Join-Path $dist $name
    $zip = Join-Path $dist "$name.zip"
    if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
    if (Test-Path $zip) { Remove-Item $zip -Force }

    New-Item -ItemType Directory -Force (Join-Path $stage 'bin'), (Join-Path $stage 'helper') | Out-Null
    Copy-Item target\release\HDRTray.exe, target\release\HDRNetflixHost.exe (Join-Path $stage 'bin')
    Copy-Item helper\com.hdrbutton.netflix.json (Join-Path $stage 'helper')
    Copy-Item addon (Join-Path $stage 'addon') -Recurse
    Copy-Item install.ps1, uninstall.ps1, README.md, LICENSE $stage

    # Each file is added by hand with a forward-slash path. Windows PowerShell's Compress-Archive
    # and ZipFile.CreateFromDirectory store backslashes, which other unzip tools misread.
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::Open($zip, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($f in Get-ChildItem $stage -Recurse -File) {
            $entry = $f.FullName.Substring($dist.Length + 1).Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $entry, [IO.Compression.CompressionLevel]::Optimal)
        }
    } finally {
        $archive.Dispose()
    }
    Remove-Item $stage -Recurse -Force

    Write-Host "Created $zip"
    Write-Host "SHA-256: $((Get-FileHash $zip -Algorithm SHA256).Hash)"
} finally {
    Pop-Location
}
