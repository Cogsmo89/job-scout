// validate.mjs: deterministic grader for outcome.md (replaces the claude -p grader run).
// Usage: node validate.mjs <dir>   <dir> holds inputs/candidates.json and outputs/{scores.json,summary.md}.
// Writes <dir>/grade.json in the grader-schema.json shape. Exit 0 = pass, 1 = fail.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const norm = s => String(s ?? '').toLowerCase()
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/\s+/g, ' ').trim();
const unquote = s => s.replace(/^["'\s]+|["'\s]+$/g, '');
const list = (a, n = 8) => a.slice(0, n).join('; ') + (a.length > n ? `; and ${a.length - n} more` : '');

export function grade(cand, scoresText, summary) {
  const jobs = cand?.jobs || [];
  const byId = new Map(jobs.map(j => [String(j.id), j]));
  const criteria = [];
  const add = (criterion, fails, ok) => criteria.push({ criterion, pass: !fails.length, evidence: fails.length ? list(fails) : ok });

  // 1. one entry per input id, no extras
  let scores = null;
  try { scores = JSON.parse(scoresText); } catch { /* reported below */ }
  const f1 = [];
  if (!Array.isArray(scores)) f1.push('outputs/scores.json is missing or not a JSON array');
  else {
    const ids = scores.map(s => String(s?.id));
    const dup = [...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))];
    const extra = ids.filter(x => !byId.has(x));
    const missing = [...byId.keys()].filter(x => !ids.includes(x));
    if (dup.length) f1.push(`duplicate ids: ${dup.join(', ')}`);
    if (extra.length) f1.push(`ids not in inputs/candidates.json: ${extra.join(', ')}`);
    if (missing.length) f1.push(`input jobs with no score: ${missing.join(', ')}`);
  }
  add('1. One entry per input job id, no extra ids', f1, `${jobs.length} input jobs and ${jobs.length} scores, ids match one to one`);
  const S = Array.isArray(scores) ? scores.filter(s => byId.has(String(s?.id))) : [];

  // 2. valid score / eligibility, evidence quoted from the job's own record
  const f2 = [];
  for (const s of S) {
    const j = byId.get(String(s.id));
    if (!Number.isInteger(s.score) || s.score < 0 || s.score > 100) f2.push(`${s.id}: score ${JSON.stringify(s.score)} is not an integer 0-100`);
    if (!['yes', 'maybe', 'no'].includes(s.eligibility)) f2.push(`${s.id}: eligibility ${JSON.stringify(s.eligibility)} is not yes/maybe/no`);
    const ev = unquote(norm(s.eligibility_evidence));
    if (ev === 'no location text') continue;
    const hay = norm([j.title, j.company, j.location, j.employment_type, j.pay_text, j.description].join(' \n '));
    const parts = ev.split(/\s*(?:\.\.\.|…)\s*/).map(unquote).filter(Boolean);
    if (!parts.length || parts.some(x => !hay.includes(x))) f2.push(`${s.id}: eligibility_evidence "${String(s.eligibility_evidence).slice(0, 90)}" is not an exact quote from that job's title, location or description`);
  }
  add('2. Valid score and eligibility; evidence quoted from the same job', f2, `all ${S.length} entries valid; every quote found in its own job record`);

  // 3. caps on 70+ scores
  const f3 = S.filter(s => s.score >= 70 && (s.eligibility === 'no' || s.pay_verdict === 'below' || (byId.get(String(s.id)).pay_max_usd_year ?? Infinity) < 100000))
    .map(s => `${s.id}: score ${s.score} with eligibility=${s.eligibility}, pay_verdict=${s.pay_verdict}, input pay_max_usd_year=${byId.get(String(s.id)).pay_max_usd_year}; must be 69 or less`);
  add('3. No 70+ score on eligibility no, pay below, or pay ceiling under 100k', f3, `${S.filter(s => s.score >= 70).length} jobs at 70+, none break the caps`);

  // 4. pay_verdict valid; no-pay jobs are "unknown"
  const f4 = [];
  for (const s of S) {
    const j = byId.get(String(s.id));
    if (!['meets', 'near', 'below', 'unknown'].includes(s.pay_verdict)) f4.push(`${s.id}: pay_verdict ${JSON.stringify(s.pay_verdict)} is not meets/near/below/unknown`);
    else if (j.pay_max_usd_year == null && !j.pay_text && s.pay_verdict !== 'unknown') f4.push(`${s.id}: input has no pay but pay_verdict is "${s.pay_verdict}"; must be "unknown"`);
  }
  add('4. pay_verdict valid; jobs without pay are "unknown"', f4, 'every pay_verdict valid; every no-pay job marked unknown');

  // 5. summary = top scores in order, URLs copied exactly
  const f5 = [];
  if (!summary) f5.push('outputs/summary.md is missing');
  else {
    const items = [...summary.matchAll(/^\s*\d+\.\s+\*\*(\d+)\*\*/gm)].map(m => +m[1]);
    const urls = [...summary.matchAll(/https?:\/\/[^\s)>\]]+/g)].map(m => m[0].replace(/[.,;]+$/, ''));
    const inputUrls = new Set(jobs.map(j => j.url));
    const n = Math.min(10, S.length);
    const top = S.map(s => s.score).sort((a, b) => b - a).slice(0, n);
    if (items.length !== n) f5.push(`summary.md lists ${items.length} numbered jobs as "N. **score** · ...", expected ${n}`);
    else if (items.join() !== top.join()) f5.push(`summary scores ${items.join(', ')} are not the top scores from scores.json in order (${top.join(', ')})`);
    const bad = urls.filter(u => !inputUrls.has(u));
    if (bad.length) f5.push(`URLs not copied exactly from inputs/candidates.json: ${bad.join(', ')}`);
    if (urls.length < items.length) f5.push(`${urls.length} URLs for ${items.length} jobs`);
  }
  add('5. summary.md: the top 10 in score order, URLs copied exactly', f5, 'summary lists the top scores in order; every URL matches an input url');

  const overall_pass = criteria.every(c => c.pass);
  const feedback = overall_pass ? '' : criteria.filter(c => !c.pass).map(c => `${c.criterion}: ${c.evidence}`).join('\n');
  return { criteria, overall_pass, feedback };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] || '.';
  const read = f => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return null; } };
  let cand = null;
  try { cand = JSON.parse(read('inputs/candidates.json')); } catch { /* grade() reports */ }
  const g = grade(cand, read('outputs/scores.json'), read('outputs/summary.md'));
  fs.writeFileSync(path.join(dir, 'grade.json'), JSON.stringify(g, null, 2));
  for (const c of g.criteria) console.log(`   ${c.pass ? 'pass' : 'FAIL'} ${c.criterion}${c.pass ? '' : ' -> ' + c.evidence.slice(0, 200)}`);
  process.exit(g.overall_pass ? 0 : 1);
}
