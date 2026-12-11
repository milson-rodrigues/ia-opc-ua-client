#!/usr/bin/env pwsh
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [Alias('Rid')]
    [ValidateSet('win-x64', 'win-x86', 'linux-x64', 'linux-arm64', 'osx-arm64', 'osx-x64')]
    [string]$Runtime,

    [Parameter(Mandatory = $false)]
    [ValidateSet('Release', 'Debug')]
    [string]$Configuration = 'Release',

    [Parameter(Mandatory = $false)]
    [switch]$SkipWebBuild,

    [Parameter(Mandatory = $false)]
    [string]$OutputDir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Remove-ResidualPublishFiles {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Directory,

        [Parameter(Mandatory = $true)]
        [string]$BuildConfiguration
    )

    if (-not (Test-Path $Directory)) {
        return
    }

    $patterns = @(
        'web.config',
        'createdump.exe',
        'createdump',
        '*.pdb',
        '*.deps.json',
        '*.staticwebassets.endpoints.json'
    )

    if ($BuildConfiguration -eq 'Release') {
        $patterns += 'appsettings.Development.json'
    }

    foreach ($pattern in $patterns) {
        Get-ChildItem -Path $Directory -Filter $pattern -File -ErrorAction SilentlyContinue |
            Remove-Item -Force
    }
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$webDir = Join-Path $repoRoot 'src/web'
$hubProject = Join-Path $repoRoot 'src/hub/IaOpcClient.Hub/IaOpcClient.Hub.csproj'
$hubWwwRoot = Join-Path $repoRoot 'src/hub/IaOpcClient.Hub/wwwroot'
$workerProject = Join-Path $repoRoot 'src/worker-classic/IaOpcClient.WorkerClassic/IaOpcClient.WorkerClassic.csproj'
$iconPath = Join-Path $repoRoot 'assets/opcua.ico'
$outputDir = if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    Join-Path $repoRoot "publish/$Runtime"
}
elseif ([System.IO.Path]::IsPathRooted($OutputDir)) {
    $OutputDir
}
else {
    Join-Path $repoRoot $OutputDir
}

Write-Host "==> Publishing IA OPC Client ($Runtime, $Configuration)" -ForegroundColor Cyan

if (-not $SkipWebBuild) {
    $packageJson = Join-Path $webDir 'package.json'
    if (-not (Test-Path $packageJson)) {
        throw "Frontend package.json not found at $packageJson. Pass -SkipWebBuild only for backend-only smoke publishes."
    }

    Write-Host "==> Building Web UI in $webDir" -ForegroundColor Cyan
    Push-Location $webDir
    try {
        $lockFile = Join-Path $webDir 'package-lock.json'
        if (Test-Path $lockFile) {
            & npm ci
        }
        else {
            & npm install
        }
        if ($LASTEXITCODE -ne 0) {
            throw "npm install/ci failed with exit code $LASTEXITCODE."
        }

        & npm run build
        if ($LASTEXITCODE -ne 0) {
            throw "npm run build failed with exit code $LASTEXITCODE."
        }
    }
    finally {
        Pop-Location
    }

    $distDir = Join-Path $webDir 'dist'
    if (-not (Test-Path $distDir)) {
        throw "Expected Vite build output directory at $distDir."
    }

    if (Test-Path $hubWwwRoot) {
        Remove-Item -Recurse -Force $hubWwwRoot
    }
    New-Item -ItemType Directory -Path $hubWwwRoot -Force | Out-Null
    Copy-Item -Path (Join-Path $distDir '*') -Destination $hubWwwRoot -Recurse -Force
    Write-Host "==> Copied Web UI bundle to $hubWwwRoot" -ForegroundColor Green
}

if (Test-Path $outputDir) {
    Remove-Item -Recurse -Force $outputDir
}
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null

Write-Host "==> Publishing IaOpcClient Hub (self-contained single-file, $Runtime)" -ForegroundColor Cyan
& dotnet publish $hubProject `
    -c $Configuration `
    -r $Runtime `
    --self-contained true `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -p:EnableCompressionInSingleFile=true `
    -p:DebugType=none `
    -p:DebugSymbols=false `
    -p:IncludeAllContentForSelfExtract=false `
    -o $outputDir
if ($LASTEXITCODE -ne 0) {
    throw "dotnet publish for IaOpcClient.Hub failed with exit code $LASTEXITCODE."
}

Remove-ResidualPublishFiles -Directory $outputDir -BuildConfiguration $Configuration

if (Test-Path $iconPath) {
    Copy-Item -Path $iconPath -Destination (Join-Path $outputDir 'opcua.ico') -Force
}

if ($Runtime -like 'win-*') {
    $workersOut = Join-Path $outputDir 'workers'
    New-Item -ItemType Directory -Path $workersOut -Force | Out-Null

    Write-Host "==> Publishing OpcClassicWorker (self-contained single-file, $Runtime)" -ForegroundColor Cyan
    & dotnet publish $workerProject `
        -c $Configuration `
        -r $Runtime `
        --self-contained true `
        -p:PublishSingleFile=true `
        -p:IncludeNativeLibrariesForSelfExtract=true `
        -p:EnableCompressionInSingleFile=true `
        -p:DebugType=none `
        -p:DebugSymbols=false `
        -p:IncludeAllContentForSelfExtract=false `
        -o $workersOut
    if ($LASTEXITCODE -ne 0) {
        throw "dotnet publish for OpcClassicWorker failed with exit code $LASTEXITCODE."
    }

    Remove-ResidualPublishFiles -Directory $workersOut -BuildConfiguration $Configuration

    $workersComDir = Join-Path $workersOut 'com'
    $regFreeManifestSrc = Join-Path $workersComDir 'opc-regfree.manifest'
    if (Test-Path $regFreeManifestSrc) {
        $rootComDir = Join-Path $outputDir 'com'
        New-Item -ItemType Directory -Path $rootComDir -Force | Out-Null
        Move-Item -Path $regFreeManifestSrc -Destination (Join-Path $rootComDir 'opc-regfree.manifest') -Force

        $remainingInWorkersCom = @(Get-ChildItem -Path $workersComDir -Force -ErrorAction SilentlyContinue)
        if ($remainingInWorkersCom.Count -eq 0) {
            Remove-Item -Path $workersComDir -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "==> Portable bundle ready at: $outputDir" -ForegroundColor Green
