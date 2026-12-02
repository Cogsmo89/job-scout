// render.mjs: merge today's scores into state/jobs.json (45-day history), mark scored jobs as seen,
// and write out/index.html. Usage: node render.mjs [--no-scores]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const p = (...a) => path.join(ROOT, ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const today = new Date().toISOString().slice(0, 10);

const cand = readJSON(p('agent', 'inputs', 'candidates.json'), { jobs: [] });
let scores = process.argv.includes('--no-scores') ? null : readJSON(p('agent', 'outputs', 'scores.json'), null);
if (scores && !Array.isArray(scores)) scores = scores.scores || null;
const hist = readJSON(p('state', 'jobs.json'), {});
const seen = readJSON(p('state', 'seen.json'), {});

let merged = 0;
if (scores) {
  const byId = new Map(scores.map(s => [String(s.id), s]));
  for (const j of cand.jobs) {
    const s = byId.get(String(j.id));
    if (!s) continue;   // unscored jobs stay unseen and come back tomorrow
    const { description, ...rest } = j;
    hist[j.id] = { ...rest, excerpt: (description || '').slice(0, 280), ...s, first_seen: hist[j.id]?.first_seen || today };
    seen[j.key] = seen[j.key] || today;
    seen[j.alt_key] = seen[j.alt_key] || today;
    merged++;
  }
}
const cutoff = Date.now() - 45 * 864e5;
for (const [id, j] of Object.entries(hist)) if (Date.parse(j.first_seen) < cutoff) delete hist[id];
fs.mkdirSync(p('state'), { recursive: true });
fs.writeFileSync(p('state', 'jobs.json'), JSON.stringify(hist, null, 1));
fs.writeFileSync(p('state', 'seen.json'), JSON.stringify(seen));

// ---------- page ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => n == null ? '' : n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${n}`;
const payCell = j => {
  const norm = j.pay_max_usd_year ? `${money(j.pay_min_usd_year)}–${money(j.pay_max_usd_year)}/yr` : 'Not stated';
  return `<span class="pay ${esc(j.pay_verdict)}">${esc(norm)}</span>${j.pay_text && j.pay_max_usd_year ? `<small>${esc(j.pay_text)}</small>` : ''}`;
};
const row = j => `<tr data-id="${esc(j.id)}" data-text="${esc(`${j.title} ${j.company} ${j.location} ${j.reason}`.toLowerCase())}">
  <td><span class="score s${Math.floor((+j.score || 0) / 10)}">${esc(j.score)}</span></td>
  <td class="job"><a href="${esc(j.url)}" target="_blank" rel="noopener">${esc(j.title)}</a><span class="co">${esc(j.company)}</span><p>${esc(j.reason)}</p>${(j.red_flags || []).length ? `<p class="flag">${esc(j.red_flags.join(' · '))}</p>` : ''}</td>
  <td>${payCell(j)}</td>
  <td><span class="pill ${esc(j.eligibility)}">${esc(j.eligibility)}</span><small>${esc(j.eligibility_evidence)}</small></td>
  <td class="meta">${esc(j.posted || '')}<small>via <a href="${esc(j.source_url)}" target="_blank" rel="noopener">${esc(j.source)}</a></small><small>found ${esc(j.first_seen)}</small></td>
  <td class="acts"><label><input type="checkbox" data-mark="applied"> Applied</label><label><input type="checkbox" data-mark="hidden"> Hide</label></td>
</tr>`;
const table = (rows, empty) => rows.length
  ? `<div class="scroll"><table><thead><tr><th>Score</th><th>Job</th><th>Pay</th><th>Philippines</th><th>Posted</th><th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table></div>`
  : `<p class="empty">${empty}</p>`;

const everything = Object.values(hist).sort((a, b) => (b.score || 0) - (a.score || 0));
// onlinejobs.ph pays local rates, so its jobs get their own section instead of competing with $100k roles
const oj = everything.filter(j => j.source === 'onlinejobs' && j.eligibility !== 'no');
const all = everything.filter(j => j.source !== 'onlinejobs');
const eligible = j => j.eligibility !== 'no';   // jobs that can't hire from the Philippines go to "Everything else"
const fresh = all.filter(j => j.first_seen === today && j.score >= 50 && eligible(j));
const top = all.filter(j => j.score >= 70 && eligible(j));
const unknown = all.filter(j => j.pay_verdict === 'unknown' && j.score >= 55 && j.score < 70 && eligible(j));
const rest = all.filter(j => !top.includes(j) && !unknown.includes(j));
const c = cand.counts || {};
const st = readJSON(p('state', 'status.json'), null);
const banner = st ? `<p class="status ${esc(st.result)}" role="status">Last run ${esc(st.time)}${st.message ? ` · ${esc(st.message)}` : ' · passed all checks'}</p>` : '';

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Job Scout</title>
<style>
:root{--bg:#f5f7f8;--surface:#fff;--fg:#16202a;--muted:#5d6875;--line:#dde2e8;--accent:#0f6e74;--good:#1d7a3a;--warn:#9a5b00;--bad:#a3302a;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#10151b;--surface:#17202a;--fg:#e5eaf0;--muted:#98a4b2;--line:#2a3541;--accent:#4cc3c9;--good:#5fd08a;--warn:#f0b35a;--bad:#f08a80;color-scheme:dark}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,Segoe UI,sans-serif;padding:24px max(16px,3vw) 64px}
main{max-width:1200px;margin:0 auto;display:grid;grid-template-columns:minmax(0,1fr);gap:28px}h1,h2{margin:0;font-weight:650}h1{font-size:1.7rem}h2{font-size:1.15rem}
a{color:var(--accent)}.sub{color:var(--muted)}.chips{display:flex;flex-wrap:wrap;gap:8px}.chip{border:1px solid var(--line);background:var(--surface);border-radius:99px;padding:2px 10px;font-size:.8rem}
.bar{display:flex;flex-wrap:wrap;gap:12px;align-items:center}input[type=search]{flex:1;min-width:200px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--fg)}
.scroll{overflow-x:auto;background:var(--surface);border:1px solid var(--line);border-radius:10px}table{border-collapse:collapse;width:100%;min-width:860px}
th,td{text-align:left;vertical-align:top;padding:10px 12px;border-bottom:1px solid var(--line)}th{font-size:.72rem;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:500}
td small{display:block;color:var(--muted);font-size:.78rem;max-width:26ch}.job{max-width:440px}.job a{font-weight:600}.co{display:block;color:var(--muted)}.job p{margin:4px 0 0}.flag{color:var(--warn);font-size:.82rem}
.score{display:inline-block;min-width:38px;text-align:center;font-weight:700;border-radius:6px;padding:2px 6px;background:var(--line);font-variant-numeric:tabular-nums}
.s7,.s8,.s9,.s10{background:var(--good);color:var(--surface)}.s5,.s6{background:var(--warn);color:var(--surface)}
.pill{font-size:.75rem;border:1px solid currentColor;border-radius:99px;padding:0 8px}.pill.yes{color:var(--good)}.pill.maybe{color:var(--warn)}.pill.no{color:var(--bad)}
.pay.meets{color:var(--good);font-weight:600}.pay.near{color:var(--warn)}.pay.below{color:var(--bad)}.meta{white-space:nowrap}.acts label{display:block;white-space:nowrap;font-size:.82rem}
tr.applied{opacity:.55}tr.applied .job a::after{content:" · applied";color:var(--good)}body:not(.showhidden) tr.hidden{display:none}.empty{color:var(--muted)}
.status{margin:0;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--surface);font-size:.9rem}.status.warn{border-color:var(--warn);color:var(--warn)}.status.error{border-color:var(--bad);color:var(--bad);font-weight:600}
details summary{cursor:pointer;font-weight:600}a:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style></head><body><main>
<header style="display:grid;gap:8px"><h1>Job Scout</h1>
<p class="sub">Remote AI automation jobs for a Philippines-based specialist, scored against your profile. Updated ${esc(today)}. Pay floor $100k/yr.</p>${banner}
<div class="chips"><span class="chip">${c.fetched ?? 0} fetched today</span><span class="chip">${c.new ?? 0} new matches</span><span class="chip">${merged} scored today</span><span class="chip">${everything.length} jobs in the last 45 days</span>${c.held_for_tomorrow ? `<span class="chip">${c.held_for_tomorrow} held for tomorrow</span>` : ''}${(cand.source_errors || []).length ? `<span class="chip">${cand.source_errors.length} source errors</span>` : ''}</div></header>
<div class="bar"><input type="search" id="q" placeholder="Filter by title, company, location…" aria-label="Filter jobs"><label><input type="checkbox" id="showhidden"> Show hidden</label></div>
<section><h2>New today</h2>${table(fresh, 'Nothing new scored 50+ today.')}</section>
<section><h2>Top matches (70+)</h2>${table(top, 'No 70+ matches yet.')}</section>
<section><h2>Pay not stated, worth checking</h2>${table(unknown, 'None right now.')}</section>
<section><h2>onlinejobs.ph (local pay, $1.5k+/month or not stated)</h2>${table(oj, 'No onlinejobs.ph matches yet.')}</section>
<details><summary>Everything else (${rest.length})</summary>${table(rest, 'None.')}</details>
<p class="sub">Sources: Himalayas, RemoteOK, Remotive, We Work Remotely, Hacker News, onlinejobs.ph, n8n, Make and Retell AI community forums, Freelancer.com, JSearch (when a key is set), Indeed (via the claude.ai connector, when available), and company job boards (Ashby, Greenhouse, Lever). Each row links to its source.</p>
</main>
<script>
const KEY='jobscout:';
const get=k=>{try{return localStorage.getItem(KEY+k)}catch{return null}};
const set=(k,v)=>{try{v?localStorage.setItem(KEY+k,v):localStorage.removeItem(KEY+k)}catch{}};
document.querySelectorAll('tr[data-id]').forEach(tr=>{
  const id=tr.dataset.id,st=get(id);
  tr.querySelectorAll('input[data-mark]').forEach(cb=>{
    cb.checked=st===cb.dataset.mark; tr.classList.toggle(cb.dataset.mark,cb.checked);
    cb.addEventListener('change',()=>{
      document.querySelectorAll('tr[data-id="'+CSS.escape(id)+'"]').forEach(r=>r.querySelectorAll('input[data-mark]').forEach(o=>{
        if(o.dataset.mark!==cb.dataset.mark)o.checked=false; else o.checked=cb.checked;
        r.classList.toggle(o.dataset.mark,o.checked);}));
      set(id,cb.checked?cb.dataset.mark:null);
    });
  });
});
document.getElementById('q').addEventListener('input',e=>{const q=e.target.value.toLowerCase();document.querySelectorAll('tr[data-id]').forEach(tr=>{tr.style.display=tr.dataset.text.includes(q)?'':'none'})});
document.getElementById('showhidden').addEventListener('change',e=>document.body.classList.toggle('showhidden',e.target.checked));
</script></body></html>`;
fs.mkdirSync(p('out'), { recursive: true });
fs.writeFileSync(p('out', 'index.html'), html);
console.log(`rendered out/index.html | merged ${merged} | history ${everything.length} | top ${top.length}`);
