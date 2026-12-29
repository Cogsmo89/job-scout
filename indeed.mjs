// indeed.mjs: pull Indeed search results through the claude.ai Indeed connector (the only sanctioned way;
// scraping indeed.com breaks its terms) and save the raw tool output to agent/inputs/indeed-raw.json.
// fetch.mjs parses that file with plain code, so the model only makes the calls and never rewrites the data.
// Best-effort: any failure leaves no file for today and the run continues without Indeed. Always exits 0.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'agent', 'inputs', 'indeed-raw.json');
const TOOL = 'mcp__claude_ai_Indeed__search_jobs';
const QUERIES = [
  ['n8n automation engineer', 'remote', 'US'],
  ['AI automation engineer', 'remote', 'US'],
  ['GoHighLevel automation', 'remote', 'US'],
  ['AI agent engineer', 'remote', 'US'],
  ['AI automation n8n', 'remote', 'PH'],
];

// The connector is rate-limited per account (error -32429, "try again in ~45 s"), and every claude session
// counts when it connects, even before a search. So: one session for all searches, and at most one more
// session, after a 90 s wait, for the searches the first one missed.
const MAX_SESSIONS = 2, RETRY_MS = 90000;
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function session(qs) {
  const prompt = `Call ${TOOL} once for each line below, with that line as the arguments, then reply with just the word DONE.\n` +
    qs.map(q => JSON.stringify(q)).join('\n');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'job-scout-indeed-'));   // empty: no project files for this call
  // Prompt on stdin and no shell, so its spaces and quotes reach claude intact.
  // --tools ToolSearch: no Bash/Read/Write, since Indeed results are untrusted text; ToolSearch loads the deferred connector tool.
  const r = spawnSync('claude', ['-p', '--tools', 'ToolSearch', '--allowedTools', TOOL, '--model', 'haiku', '--output-format', 'stream-json', '--verbose'],
    { cwd, input: prompt, encoding: 'utf8', timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  // Windows refuses to delete a folder a lingering child process still holds (EPERM); a leftover empty temp dir is harmless.
  try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); } catch {}
  const calls = {}, got = [];
  for (const line of String(r.stdout || '').split('\n')) {
    let m; try { m = JSON.parse(line); } catch { continue; }
    for (const c of m.message?.content || []) {
      if (c.type === 'tool_use' && c.name === TOOL) calls[c.id] = c.input;
      if (c.type === 'tool_result' && calls[c.tool_use_id] && !c.is_error) {
        let t = Array.isArray(c.content) ? c.content.map(x => x.text || '').join('') : String(c.content || '');
        try { t = JSON.parse(t).result ?? t; } catch {}
        if (/\*\*Job Title:\*\*/.test(t)) got.push({ ...calls[c.tool_use_id], text: t });
      }
    }
  }
  return got;
}

// A failed run must not leave the last good file: fetch.mjs would reread it when the UTC date still matches.
fs.rmSync(OUT, { force: true });
const same = (a, b) => a.search === b.search && a.country_code === b.country_code;
let todo = QUERIES.map(([search, location, country_code]) => ({ search, location, country_code }));
const results = [];
for (let s = 0; s < MAX_SESSIONS && todo.length; s++) {
  if (s) sleep(RETRY_MS);
  const got = session(todo).filter(g => todo.some(q => same(q, g)));
  results.push(...got);
  todo = todo.filter(q => !got.some(g => same(q, g)));
}
for (const q of todo) console.log(`indeed: "${q.search}" (${q.country_code}) returned nothing`);

if (!results.length) {
  console.log('indeed: no results today (connector down or rate-limited); continuing without Indeed');
  process.exit(0);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ fetched: new Date().toISOString().slice(0, 10), results }, null, 1));
console.log(`indeed: ${results.length}/${QUERIES.length} searches saved`);
