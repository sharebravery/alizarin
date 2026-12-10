param(
    [Parameter(Mandatory)][string]$Tag,
    [Parameter(Mandatory)][string]$Output
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

if (-not $IsWindows -or [Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw 'This package requires a native Windows x64 host.'
}

$target = 'x86_64-pc-windows-msvc'
$outputDirectory = (New-Item -ItemType Directory -Force -Path $Output).FullName
$stage = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ([guid]::NewGuid()))).FullName
Push-Location (Join-Path $PSScriptRoot '../..')
try {
    node .github/scripts/check-release.mjs $Tag
    pnpm tauri build --ci --target $target --bundles nsis -- --locked

    $version = $Tag.Substring(1)
    $installer = "src-tauri/target/$target/release/bundle/nsis/Alizarin_${version}_x64-setup.exe"
    $distribution = New-Item -ItemType Directory -Path (Join-Path $stage 'distribution')
    $notices = New-Item -ItemType Directory -Path (Join-Path $distribution.FullName 'Third-Party-Notices')
    Copy-Item $installer (Join-Path $distribution.FullName "Alizarin-$Tag-windows-x64-setup.exe")
    Copy-Item LICENSE $distribution.FullName
    Copy-Item -Path @(
        'licenses/SHADCN.txt'
        'licenses/FORMAT.txt'
        'licenses/NATIVE-UPSTREAM.md'
        'licenses/NSIS.txt'
        'licenses/NSIS-TAURI-UTILS.txt'
        'dist/renderer-licenses.md'
    ) -Destination $notices.FullName
    Copy-Item node_modules/tailwindcss/LICENSE (Join-Path $notices.FullName 'TAILWIND-CSS.txt')
    Copy-Item node_modules/tw-animate-css/LICENSE (Join-Path $notices.FullName 'TW-ANIMATE-CSS.txt')
    $sysroot = rustc --print sysroot
    Copy-Item (Join-Path $sysroot 'share/doc/rust/COPYRIGHT-library.html') (Join-Path $notices.FullName 'RUST-STANDARD-LIBRARY.html')
    cargo about generate --manifest-path src-tauri/Cargo.toml --config licenses/about.toml `
        --target $target --locked --fail --features tauri/custom-protocol `
        --output-file (Join-Path $notices.FullName 'native-licenses.md') licenses/native-licenses.hbs

    Compress-Archive -Path (Join-Path $distribution.FullName '*') `
        -DestinationPath (Join-Path $outputDirectory "Alizarin-$Tag-windows-x64.zip")
} finally {
    Pop-Location
    Remove-Item -LiteralPath $stage -Recurse -Force
}
