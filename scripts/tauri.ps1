<#
.SYNOPSIS
  Run Tauri CLI with the shared portable Rust toolchain (rustup + winlibs mingw64, GNU target).

.DESCRIPTION
  The toolchain comes from the environment, shared by every Tauri / Rust project on this
  machine: RUSTUP_HOME, CARGO_HOME, RUSTUP_TOOLCHAIN=stable-x86_64-pc-windows-gnu and PATH
  entries for <toolchain>\cargo\bin and <toolchain>\mingw64\bin (user-level environment
  variables, currently E:\Toolchains\tauri-gnu). When a different Rust setup is configured
  in the environment, it is used as-is.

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

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    [Console]::Error.WriteLine('cargo not found. Configure the shared Rust toolchain environment (RUSTUP_HOME / CARGO_HOME / RUSTUP_TOOLCHAIN and PATH with cargo\bin + mingw64\bin) or install Rust stable.')
    exit 127
}

Push-Location $root
try {
    & pnpm tauri $Operation @Rest
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
