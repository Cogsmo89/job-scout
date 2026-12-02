# Fetch jobs, run the scoring agent, check it with validate.mjs, iterate with feedback, render the page.
# Exit 0 = pass (or nothing new today), 1 = fail, 2 = preflight.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$MAX_ITERATIONS = 3
$Model = if ($env:MODEL) { $env:MODEL } else { 'opus' }
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$utf8 = New-Object Text.UTF8Encoding($false)

# third-party tokens only
if (Test-Path agent\.env) {
  Get-Content agent\.env | ForEach-Object {
    if ($_ -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') { Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2].Trim('"') }
  }
}
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue   # a key in env would switch to API billing

$ts = Get-Date -Format 'yyyy-MM-ddTHH-mm-ss'
$Run = Join-Path $PSScriptRoot "runs\$ts"
New-Item -ItemType Directory -Force $Run, (Join-Path $PSScriptRoot 'state') | Out-Null
$Agent = Join-Path $PSScriptRoot 'agent'
$warn = ''

# Last-run status shown at the top of out/index.html, so a failed or skipped run is visible on the page.
function Save-Status([string]$Result, [string]$Message) {
  if ($Result -eq 'ok' -and $warn) { $Result = 'warn' }
  $o = [ordered]@{ time = (Get-Date -Format 'yyyy-MM-dd HH:mm'); result = $Result; message = (($Message, $warn) | Where-Object { $_ }) -join ' '; run = "runs/$ts" }
  [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'state\status.json'), ($o | ConvertTo-Json), $utf8)
}

if (-not (Test-Path "$Agent\inputs\profile.md")) {
  Write-Error 'Missing agent\inputs\profile.md. Copy agent\inputs.example\profile.md there and edit it.' -ErrorAction Continue; exit 2
}

$status = (& claude auth status) -join "`n"
if ($status -notmatch '"loggedIn":\s*true') {
  Save-Status 'error' "Claude is not logged in, so today's run was skipped. Run 'claude auth login' in a terminal."
  & node render.mjs --no-scores
  Write-Error "Not logged in: run 'claude auth login'" -ErrorAction Continue; exit 2
}
try {
  $exp = [datetime](($status | ConvertFrom-Json).loginExpiresAt)
  if ($exp -lt (Get-Date).AddDays(3)) { $warn = "Claude login expires $($exp.ToLocalTime().ToString('yyyy-MM-dd HH:mm')); run 'claude auth login' before then to keep daily runs working." }
} catch { }

function Invoke-Claude([string]$Dir, [string]$Prompt, [string[]]$More) {
  $a = (@('-p', $Prompt) + $More) | ForEach-Object { $_ -replace '"', '\"' }
  Push-Location $Dir
  try { $out = & claude @a } finally { Pop-Location }
  return ($out -join "`n")
}

# 1. Indeed via the claude.ai connector (best-effort; writes agent/inputs/indeed-raw.json), then the job feeds (plain code, no LLM)
& node indeed.mjs
# Scoring needs no claude.ai connectors; connecting them anyway uses up the Indeed connector's rate limit (-32429).
$env:ENABLE_CLAUDEAI_MCP_SERVERS = 'false'
& node fetch.mjs
$fx = $LASTEXITCODE
Copy-Item "$Agent\inputs\candidates.json" $Run -ErrorAction SilentlyContinue
if ($fx -eq 3) { Save-Status 'ok' 'No new jobs today.'; & node render.mjs --no-scores; Write-Host "No new jobs today: $Run"; exit 0 }
if ($fx -ne 0) { Save-Status 'error' 'Every job feed failed today; see the run folder.'; & node render.mjs --no-scores; Write-Host "fetch failed, see $Run\candidates.json"; exit 1 }

$task = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'task.md'))

# 2. score -> check (validate.mjs, no LLM) -> iterate with the failures as feedback
Remove-Item "$Agent\outputs" -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$Agent\outputs" | Out-Null
$feedback = ''; $passed = $false; $last = $null
for ($i = 1; $i -le $MAX_ITERATIONS; $i++) {
  $it = Join-Path $Run "iter-$i"; $last = $it
  New-Item -ItemType Directory -Force "$it\outputs", "$it\inputs" | Out-Null
  Copy-Item "$Agent\inputs\candidates.json" "$it\inputs" -Force
  $prompt = $task
  if ($feedback) { $prompt = "$task`n`nYour previous attempt was checked and did not pass. Failures:`n$feedback`nFix every failing point and rewrite the deliverables in outputs/." }

  Write-Host "== iteration ${i}: running agent ($Model)"
  $txt = Invoke-Claude $Agent $prompt @('--allowedTools', 'Read,Glob,Write(outputs/**),Edit(outputs/**)', '--output-format', 'json', '--permission-mode', 'dontAsk', '--model', $Model, '--no-session-persistence')
  [IO.File]::WriteAllText("$it\result.json", $txt, $utf8)
  try { $r = $txt | ConvertFrom-Json } catch { $r = $null }
  if (-not $r -or $r.is_error) { Save-Status 'error' 'The scoring agent failed today; see the run folder.'; & node render.mjs --no-scores; Write-Host "agent run failed, see $it\result.json"; exit 1 }
  Write-Host ("   model: " + (($r.modelUsage.PSObject.Properties.Name) -join ', '))
  Copy-Item "$Agent\outputs\*" "$it\outputs" -Recurse -Force -ErrorAction SilentlyContinue

  Write-Host "== iteration ${i}: checking"
  & node validate.mjs $it
  if ($LASTEXITCODE -eq 0) { $passed = $true; Write-Host '   PASS'; break }
  $feedback = (Get-Content "$it\grade.json" -Raw -Encoding UTF8 | ConvertFrom-Json).feedback
  Write-Host '   not passed'
}

Copy-Item "$last\result.json", "$last\grade.json" $Run -Force
Copy-Item "$last\outputs" "$Run\outputs" -Recurse -Force

# 3. page (renders the best attempt even if the check did not pass)
if ($passed) { Save-Status 'ok' '' } else { Save-Status 'warn' "Scores did not pass every check after $MAX_ITERATIONS attempts; shown anyway." }
& node render.mjs
if ($passed) { Write-Host "PASSED: $Run"; exit 0 }
Write-Host "NOT PASSED after $MAX_ITERATIONS iterations: $Run"; exit 1
