#!/usr/bin/env bash
# Fetch jobs, run the scoring agent, check it with validate.mjs, iterate with feedback, render the page.
# Exit 0 = pass (or nothing new today), 1 = fail, 2 = preflight. Windows scheduling uses run.ps1.
set -u
cd "$(dirname "$0")"
MAX_ITERATIONS=3
MODEL="${MODEL:-opus}"
PY="$(command -v python || command -v python3)"
export PYTHONIOENCODING=utf-8

[ -f agent/.env ] && { set -a; . agent/.env; set +a; }   # third-party tokens only
unset ANTHROPIC_API_KEY                                    # a key in env would switch to API billing

TS="$(date +%Y-%m-%dT%H-%M-%S)"
RUN="$PWD/runs/$TS"; mkdir -p "$RUN" state
status() { "$PY" -c "import json,sys,datetime;json.dump({'time':datetime.datetime.now().strftime('%Y-%m-%d %H:%M'),'result':sys.argv[1],'message':sys.argv[2],'run':'runs/'+sys.argv[3]},open('state/status.json','w',encoding='utf-8'))" "$1" "$2" "$TS"; }

[ -f agent/inputs/profile.md ] || { echo "Missing agent/inputs/profile.md. Copy agent/inputs.example/profile.md there and edit it." >&2; exit 2; }

if ! claude auth status 2>/dev/null | grep -q '"loggedIn": true'; then
  status error "Claude is not logged in, so today's run was skipped. Run 'claude auth login' in a terminal."
  node render.mjs --no-scores; echo "Not logged in: run 'claude auth login'" >&2; exit 2
fi
[ -n "$PY" ] || { echo "python not found" >&2; exit 2; }

node indeed.mjs   # Indeed via the claude.ai connector; best-effort, never fails the run
export ENABLE_CLAUDEAI_MCP_SERVERS=false   # scoring needs no claude.ai connectors; connecting them uses up Indeed's rate limit
node fetch.mjs; FX=$?
cp agent/inputs/candidates.json "$RUN/" 2>/dev/null
[ "$FX" = 3 ] && { status ok "No new jobs today."; node render.mjs --no-scores; echo "No new jobs today: $RUN"; exit 0; }
[ "$FX" = 0 ] || { status error "Every job feed failed today; see the run folder."; node render.mjs --no-scores; echo "fetch failed" >&2; exit 1; }

TASK="$(cat task.md)"
pyget() { "$PY" -c "import json,sys;d=json.load(open(sys.argv[1],encoding='utf-8'));print(eval(sys.argv[2]))" "$1" "$2"; }

rm -rf agent/outputs; mkdir -p agent/outputs
FEEDBACK=""; PASSED=0; LAST=""
for i in $(seq 1 "$MAX_ITERATIONS"); do
  IT="$RUN/iter-$i"; mkdir -p "$IT/outputs" "$IT/inputs"; LAST="$IT"
  cp agent/inputs/candidates.json "$IT/inputs/"
  PROMPT="$TASK"
  [ -n "$FEEDBACK" ] && PROMPT="$TASK

Your previous attempt was checked and did not pass. Failures:
$FEEDBACK
Fix every failing point and rewrite the deliverables in outputs/."

  echo "== iteration $i: running agent ($MODEL)"
  (cd agent && claude -p "$PROMPT" --allowedTools "Read,Glob,Write(outputs/**),Edit(outputs/**)" --output-format json --permission-mode dontAsk \
      --model "$MODEL" --no-session-persistence) > "$IT/result.json" 2> "$IT/stderr.txt"
  if [ "$(pyget "$IT/result.json" "d.get('is_error', True)" 2>/dev/null)" != "False" ]; then
    status error "The scoring agent failed today; see the run folder."; node render.mjs --no-scores
    echo "agent run failed, see $IT/result.json and $IT/stderr.txt" >&2; exit 1
  fi
  echo "   model: $(pyget "$IT/result.json" "', '.join(d['modelUsage'])")"
  cp -r agent/outputs/. "$IT/outputs/" 2>/dev/null

  echo "== iteration $i: checking"
  if node validate.mjs "$IT"; then PASSED=1; echo "   PASS"; break; fi
  FEEDBACK="$(pyget "$IT/grade.json" "d['feedback']")"
  echo "   not passed"
done

cp "$LAST/result.json" "$LAST/grade.json" "$RUN/"; cp -r "$LAST/outputs" "$RUN/outputs"
if [ "$PASSED" = 1 ]; then status ok ""; else status warn "Scores did not pass every check after $MAX_ITERATIONS attempts; shown anyway."; fi
node render.mjs
if [ "$PASSED" = 1 ]; then echo "PASSED: $RUN"; exit 0; fi
echo "NOT PASSED after $MAX_ITERATIONS iterations: $RUN"; exit 1
