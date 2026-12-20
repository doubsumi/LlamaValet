<#
.SYNOPSIS
  Run Tauri CLI with the portable Rust toolchain (rustup + winlibs mingw64, GNU target).

.EXAMPLE
  pnpm tauri dev
  scripts\tauri.ps1 build --debug --no-bundle
  scripts\tauri.ps1 build --no-bundle
#>
param(
    [Parameter(Position = 0)]
    [string]$Operation = 'dev',
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# Reuse the portable toolchain shipped with the sibling NotosDesktopMicroNotes project
# unless the caller already configured a Rust toolchain in the environment.
$toolchain = 'E:\Projects\NotosDesktopMicroNotes\.toolchain'
if (-not $env:RUSTUP_HOME -and (Test-Path (Join-Path $toolchain 'rustup'))) {
    $env:RUSTUP_HOME = Join-Path $toolchain 'rustup'
    $env:CARGO_HOME = Join-Path $toolchain 'cargo'
    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
    $env:PATH = "$(Join-Path $toolchain 'cargo\bin');$(Join-Path $toolchain 'mingw64\bin');$env:PATH"
}

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    [Console]::Error.WriteLine('cargo not found. Set RUSTUP_HOME / CARGO_HOME / PATH or install Rust stable.')
    exit 127
}

Push-Location $root
try {
    & pnpm tauri $Operation @Rest
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
