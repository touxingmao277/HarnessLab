#requires -Version 7.3
param(
    [ValidateSet('All', 'Base', 'Real')][string]$Suite = 'All',
    [switch]$Dependencies,
    [switch]$External,
    [switch]$KeepData
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$env:PYTHONUTF8 = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:HARNESSLAB_MODEL_KEY = ''
if ($External -and $Suite -eq 'Base') { throw 'External requires Real or All' }
if ($Dependencies -and $Suite -eq 'Real') { throw 'Dependencies requires Base or All' }
if ($Suite -ne 'Base') {
    foreach ($model in 'qwen2.5:1.5b', 'qwen2.5:0.5b') { ollama show $model | Out-Null }
}
if ($Suite -ne 'Real') {
    if (Test-Path -LiteralPath '.cache/office-tools') {
        $env:PYTHONPATH = (Resolve-Path '.cache/office-tools').Path + [IO.Path]::PathSeparator + $env:PYTHONPATH
    }
    python -c 'import docx, pptx'
}
node -e 'require("./tests/node_modules/playwright")'

function Invoke-ContainerCheck([string]$Name) {
    docker compose cp "tests/$Name.py" "app:/tmp/$Name.py"
    docker compose exec -T -e PYTHONPATH=/app -e LAB_URL=http://127.0.0.1:3000 `
        -e DATA_PATH=$env:DATA_PATH -e DATA_ROOT=/tmp/context-$id `
        app python -u "/tmp/$Name.py"
}

function Invoke-Acceptance([string]$Name, [int]$Port) {
    $real = $Name -eq 'real'
    $env:LIVE_OLLAMA = [int]$real
    $env:PORT = $Port
    $env:LAB_URL = "http://127.0.0.1:$Port"
    $env:COMPOSE_PROJECT_NAME = "harnesslab-qa-$Name-$id"
    $root = "$env:QA_DIR/$Name"
    $env:DATA_PATH = $root
    New-Item -ItemType Directory -Path $root | Out-Null
    Write-Output "QA $root"
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        docker compose up -d --build --wait
        Write-Output "Fresh start (seconds) $($watch.Elapsed.TotalSeconds)"
        docker compose cp tests/client.py app:/tmp/client.py
        if ($real) {
            $recovery = 'tests/ollama.py'
            foreach ($phase in 'init','bad','chat','stream','permissions','tool','lab','dual','parallel') {
                python -u tests/ollama.py $phase
            }
            if ($External) { python -u tests/ollama.py external }
        } else {
            $recovery = 'tests/recovery.py'
            $options = @(if ($Dependencies) { '--dependencies' })
            python -u tests/acceptance.py @options
            Invoke-ContainerCheck protocols
            docker compose restart app
            docker compose up -d --wait
            docker compose cp tests/client.py app:/tmp/client.py
        }
        Invoke-ContainerCheck sandbox
        node tests/browser.cjs

        python -u $recovery before
        docker compose kill -s SIGKILL app
        docker compose up -d --wait
        python -u $recovery after
        docker compose down
        docker compose up -d --build --wait
        python -u $recovery after
        docker compose down

        $copy = "$root-restore"
        if (Test-Path -LiteralPath $copy) { throw "Restore target already exists" }
        Copy-Item -LiteralPath $root -Destination $copy -Recurse
        $env:DATA_PATH = $copy
        $watch.Restart()
        docker compose up -d --wait
        Write-Output "Restored start (seconds) $($watch.Elapsed.TotalSeconds)"
        python -u $recovery restore
    } finally {
        docker compose down
    }
    python tests/verify_data.py $root
    Write-Output "PASS $Name"
}

$id = [guid]::NewGuid().ToString('N').Substring(0,8)
$env:QA_DIR = "./.cache/tests/$id"
New-Item -ItemType Directory -Path $env:QA_DIR | Out-Null
if ($Suite -ne 'Real') { Invoke-Acceptance base 3312 }
if ($Suite -ne 'Base') { Invoke-Acceptance real 3319 }
if (-not $KeepData) {
    $target = (Resolve-Path -LiteralPath $env:QA_DIR).Path
    $expected = Join-Path (Get-Location).Path ".cache/tests/$id"
    foreach ($dir in '.cache', '.cache/tests', $target) {
        if ((Get-Item -LiteralPath $dir).LinkType) { throw "Unexpected link at $dir" }
    }
    if ($target -ne $expected -or (Get-ChildItem -LiteralPath $target -Recurse -Force -Attributes ReparsePoint)) {
        throw "Inspect test directory manually $target"
    }
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Remove-Item -LiteralPath $target -Recurse -Force
            break
        } catch [System.IO.IOException] {
            if ($attempt -eq 3) { throw }
            Start-Sleep -Seconds 1
        }
    }
}
Write-Output "Acceptance suite PASS ($Suite)"
