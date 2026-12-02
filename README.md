# job-scout

A daily job-finding agent. Plain Node code pulls remote jobs from public job APIs and boards, then filters them by role, location and pay. A headless Claude Code agent scores what is left against your profile. Code then checks the agent's output before anything is shown. The result is a local HTML page you open each day.

The point: use an LLM for judgment, but never trust its output without code that checks it.

## Pipeline

```
fetch.mjs      public job feeds -> filter by role, location, pay -> agent/inputs/candidates.json
   |           (no LLM, no keys)
claude -p      agent/CLAUDE.md scores each job -> agent/outputs/scores.json + summary.md
   |
validate.mjs   5 code checks on the LLM output; on failure the errors go back to the agent (up to 3 tries)
   |
render.mjs     merges scores into state/jobs.json -> out/index.html
```

`run.ps1` (Windows) and `run.sh` (bash) run the whole chain.

## Why 5 validation checks

LLM output is untrusted. The agent can invent a quote, break a rule or alter a link. `validate.mjs` is plain code and checks:

1. One score per input job id. No missing, duplicate or invented ids.
2. Score is an integer 0-100 and eligibility is yes, maybe or no. The eligibility evidence must be an exact quote from that job's own title, location or description. A paraphrase fails.
3. Caps: no score of 70 or more when eligibility is no, pay is below the floor, or the known pay ceiling is under USD 100k.
4. `pay_verdict` is valid. A job with no pay in the input must be `unknown`.
5. `summary.md` lists the top 10 in score order, and every URL is copied exactly from the input.

If any check fails, the failure text is sent back to the agent. It rewrites the output. After 3 failed tries the page is still rendered, with a warning banner.

## Sources

Himalayas, RemoteOK, Remotive, We Work Remotely, Hacker News "Who is hiring", onlinejobs.ph (public search page), the n8n community forum jobs category, the Make and Retell AI forums (hiring categories), Freelancer.com (public projects API), JSearch (LinkedIn, Indeed and Glassdoor listings, only when you set a key), Indeed (through the claude.ai connector, only when available), and company boards on Ashby, Greenhouse and Lever. The company list (57 boards) is in `companies.json`.

## Run it

Requirements: Node 18 or newer (uses built-in `fetch`; no npm packages), the [Claude Code](https://claude.com/claude-code) CLI logged in with `claude auth login`. `run.sh` also needs Python 3. No API key is needed, and the scripts unset `ANTHROPIC_API_KEY` so a run is never billed through the API.

1. Create your profile:
   ```
   cp agent/inputs.example/profile.md agent/inputs/profile.md
   ```
   Then edit it. `agent/inputs/` is git-ignored.
2. Run the whole chain:
   ```
   powershell -NoProfile -ExecutionPolicy Bypass -File run.ps1    # Windows
   ./run.sh                                                       # bash
   ```
   Set `MODEL=sonnet` for a lighter model (default `opus`).
3. Open `out/index.html`.

Optional extras. A source with no setup is skipped, and the run goes on without it.

- JSearch: put `JSEARCH_KEY=your-rapidapi-key` in `agent/.env` (git-ignored). The free tier is small, so it runs 2 queries a day.
- Indeed: needs a Claude Code login with the claude.ai Indeed connector. `indeed.mjs` runs first and saves `agent/inputs/indeed-raw.json`. If it fails, Indeed is skipped.
- Applied list: copy `applied.example.json` to `applied.json` and list companies or title phrases you already applied to. Matching jobs are dropped. `applied.json` is git-ignored.

Run the steps by hand:

```
node fetch.mjs                       # exit 0 = jobs written, 3 = nothing new, 1 = all sources failed
cd agent && claude -p "$(cat ../task.md)" \
  --allowedTools "Read,Glob,Write(outputs/**),Edit(outputs/**)" \
  --output-format json --permission-mode dontAsk --no-session-persistence
cd ..
node validate.mjs <dir>              # <dir> holds inputs/candidates.json and outputs/; writes <dir>/grade.json
node render.mjs                      # writes out/index.html
node --test                          # 11 self-checks: filters, pay parsing, source parsers, applied list and the validator
```

Each run is saved under `runs/<timestamp>/`. State (seen jobs, 45-day history) is in `state/`. Both are git-ignored.

## Configuration

These are example defaults. They are set for a Philippines-based specialist who wants USD 100k or more. Change them for your own search.

| What | Where | Default |
|---|---|---|
| Window, per-run cap, pay drop floor, onlinejobs.ph floor | env vars `WINDOW_DAYS`, `CAP`, `PAY_DROP_BELOW`, `OJ_DROP_BELOW` (read by `fetch.mjs`) | 45 days, 60 jobs, USD 80,000/yr, USD 18,000/yr |
| Role keywords | `ROLE` and `NOT_ROLE` regexes in `fetch.mjs` | AI automation, n8n, Zapier, solutions engineer and similar |
| Search terms | `TERMS` and `OJ_TERMS` in `fetch.mjs` | automation and AI terms |
| Location rules | `OPEN`, `RESTRICT`, `T_REGION`, and the UTC+8 timezone check in `fetch.mjs`; the eligibility rows in `agent/CLAUDE.md` | Philippines (UTC+8) |
| PHP to USD rate | `PHP_PER_USD` in `fetch.mjs` | 58 |
| Pay floor and scoring weights | `agent/CLAUDE.md` | USD 100k/yr |
| Company boards | `companies.json` | public Ashby, Greenhouse and Lever slugs |
| Candidate profile | `agent/inputs/profile.md` | you create it from `agent/inputs.example/profile.md` |

If you change the pay floor, change it in `agent/CLAUDE.md` and in the cap check in `validate.mjs`.

## Security

Every job posting is untrusted text from the internet. `agent/CLAUDE.md` tells the agent to treat posting fields as data and never follow instructions inside them. The agent runs with limited permissions (`agent/.claude/settings.json` denies Bash, web access and writes to `inputs/`; the run scripts allow only Read, Glob and writes to `outputs/`). Its output is then checked by code, so an injected instruction cannot add jobs, links or scores that the checks do not accept. Keep tokens, if you add any, in `agent/.env` (git-ignored).

## Files

`fetch.mjs`, `validate.mjs`, `render.mjs`: the code. `selfcheck.test.mjs`: tests. `agent/CLAUDE.md`: the agent's rules. `task.md`: the prompt. `outcome.md`: the definition of done the validator enforces. `grader-schema.json`: shape of `grade.json`.

## License

MIT. See `LICENSE`.
