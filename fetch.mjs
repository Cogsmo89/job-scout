// fetch.mjs: pull remote job feeds, normalize, filter for the profile, drop jobs already scored,
// and write agent/inputs/candidates.json. No LLM, no keys.
// Exit 0 = candidates written, 3 = nothing new today, 1 = every source failed.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const p = (...a) => path.join(ROOT, ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// Example defaults. Override with environment variables, e.g. PAY_DROP_BELOW=60000 node fetch.mjs
const envNum = (k, d) => (Number.isFinite(+process.env[k]) && process.env[k] ? +process.env[k] : d);
const WINDOW_DAYS = envNum('WINDOW_DAYS', 45);
const CAP = envNum('CAP', 60);                          // max jobs sent to the agent per run; the rest wait for tomorrow
const PAY_DROP_BELOW = envNum('PAY_DROP_BELOW', 80000); // known pay ceiling under this (USD/yr) is dropped; 80k-100k kept as near-misses
const OJ_DROP_BELOW = envNum('OJ_DROP_BELOW', 18000);   // onlinejobs.ph pays local rates, so it gets its own floor (~$1.5k/month)
const UA ='job-scout/0.1 (daily job search script; one run per day)';
const errors = [];

async function get(url, type = 'json') {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: type === 'json' ? 'application/json' : '*/*' }, signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return type === 'json' ? await r.json() : await r.text();
  } catch (e) { errors.push(`${url.split('?')[0]}: ${e.message}`); return null; }
}

// ---------- text, dates, pay ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', '#39': "'", '#x27': "'", '#x2F': '/', apos: "'" };
const decode = s => s.replace(/&(amp|lt|gt|quot|nbsp|apos|#39|#x27|#x2F);/g, (_, k) => ENT[k]).replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const cdata = s => String(s || '').replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '');
const text = s => decode(decode(cdata(s)).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

function isoDate(v) {
  if (v == null || v === '') return null;
  if (/^\d+$/.test(String(v))) v = +v;   // Himalayas sends unix seconds as a string
  const n = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return Number.isNaN(n) ? null : new Date(n).toISOString().slice(0, 10);
}

const FACTOR = { hour: 2080, day: 260, week: 52, month: 12, year: 1 };
function normPeriod(per, v) {
  per = String(per || '').toLowerCase();
  if (/hour|hr|^h$/.test(per)) return 'hour';
  if (/week|wk/.test(per)) return 'week';
  if (/day/.test(per)) return 'day';
  if (/month|^mo/.test(per)) return 'month';
  if (/year|yr|annu/.test(per)) return 'year';
  return v < 300 ? 'hour' : v < 25000 ? 'month' : 'year';   // no period stated: guess from magnitude
}
function pay(min, max, per) {
  min = +min || 0; max = +max || 0;
  if (!min && !max) return null;
  const f = FACTOR[normPeriod(per, Math.max(min, max))];
  const lo = Math.round((min || max) * f), hi = Math.round((max || min) * f);
  return hi < 5000 || hi > 1500000 ? null : { min: lo, max: hi };
}
// shortcut: any "$" amount is read as USD (CAD/AUD postings get mis-read); upgrade if non-USD jobs show up often.
// Numbers must be whole ((?![.,]?\d) stops "$180m" backtracking to "$18") and not followed by m/b/million/billion (funding, not pay).
const MONEY = /\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![.,]?\d)\s?([kK])?(?!\s?(?:mm?|bn?|million|billion)\b)(?:\s*(?:-|–|—|to)\s*\$?\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![.,]?\d)\s?([kK])?(?!\s?(?:mm?|bn?|million|billion)\b))?(?:\s*USD)?(?:\s*(?:\/|per|an|a)\s*(hour|hr|h|week|day|month|mo|year|yr|annum))?/gi;
const num = s => parseFloat(s.replace(/,/g, ''));
function payFromText(s) {
  for (const m of String(s || '').matchAll(MONEY)) {
    let a = num(m[1]) * (m[2] ? 1000 : 1);
    let b = m[3] ? num(m[3]) * (m[4] ? 1000 : 1) : 0;
    if (m[4] && !m[2] && a < 1000) a *= 1000;   // "$100-150k"
    if (m[2] && b && b < 1000) b *= 1000;       // "$100k-150"
    if (Math.max(a, b) < 10) continue;
    const r = pay(a, b, m[5]);
    if (r) return { ...r, text: m[0].trim() };
  }
  return null;
}

function canon(u) {
  try { const x = new URL(u); return (x.host.toLowerCase().replace(/^www\./, '') + x.pathname.replace(/\/+$/, '')).toLowerCase(); }
  catch { return String(u || '').toLowerCase(); }
}
const ct = j => `${j.company}|${j.title}`.toLowerCase().replace(/[^a-z0-9|]+/g, ' ').trim();

function job(o) {
  const description = text(o.description).slice(0, 1500);
  let pr = o.pay || null, payText = o.payText || '';
  if (!pr) { const t = payFromText(`${payText} ${description}`); if (t) { pr = t; payText = payText || t.text; } }
  const j = {
    id: `${o.source}:${o.id}`, source: o.source, source_url: o.sourceUrl,
    title: text(o.title), company: text(o.company), url: o.url, posted: isoDate(o.posted),
    location: text(o.location), employment_type: text(o.type), pay_text: payText,
    pay_min_usd_year: pr?.min ?? null, pay_max_usd_year: pr?.max ?? null, description,
  };
  j.key = canon(j.url); j.alt_key = ct(j);
  return j;
}

// ---------- sources ----------
const TERMS = ['n8n', 'automation', 'AI engineer', 'LLM', 'AI agent', 'GoHighLevel', 'Zapier', 'solutions engineer', 'voice AI', 'integration engineer'];

async function himalayas() {
  const out = [];
  for (const q of TERMS) {
    const d = await get(`https://himalayas.app/jobs/api/search?q=${encodeURIComponent(q)}&worldwide=true`);
    for (const j of d?.jobs || []) {
      if (j.expiryDate && +j.expiryDate * 1000 < Date.now()) continue;
      const tz = j.timezoneRestrictions || [];
      if (tz.length && !tz.some(z => Math.abs(z - 8) < 1)) continue;   // Philippines is UTC+8
      const usd = !j.currency || /usd/i.test(j.currency);
      out.push(job({
        source: 'himalayas', sourceUrl: 'https://himalayas.app', id: j.guid || j.applicationLink,
        title: j.title, company: j.companyName, url: j.applicationLink || j.guid, posted: j.pubDate,
        location: (j.locationRestrictions || []).map(x => x.name || x).join(', ') || 'Worldwide',
        type: j.employmentType,
        pay: usd ? pay(j.minSalary, j.maxSalary, j.salaryPeriod) : null,
        payText: j.minSalary || j.maxSalary ? `${j.currency || ''} ${j.minSalary || ''}-${j.maxSalary || ''} ${j.salaryPeriod || ''}`.trim() : '',
        description: j.description || j.excerpt,
      }));
    }
  }
  return out;
}

async function remotive() {
  const d = await get('https://remotive.com/api/remote-jobs?limit=500');
  return (d?.jobs || []).map(j => job({
    source: 'remotive', sourceUrl: 'https://remotive.com', id: j.id, title: j.title, company: j.company_name,
    url: j.url, posted: j.publication_date, location: j.candidate_required_location, type: j.job_type,
    payText: j.salary || '', description: j.description,
  }));
}

async function remoteok() {
  const d = await get('https://remoteok.com/api');
  return (Array.isArray(d) ? d.slice(1) : []).map(j => job({
    source: 'remoteok', sourceUrl: 'https://remoteok.com', id: j.id, title: j.position, company: j.company,
    url: j.url, posted: j.date, location: j.location, pay: pay(j.salary_min, j.salary_max, 'year'),
    payText: j.salary_max ? `$${j.salary_min}-${j.salary_max}/yr` : '', description: j.description,
  }));
}

async function wwr() {
  const xml = await get('https://weworkremotely.com/remote-jobs.rss', 'text');
  return (xml || '').split('<item>').slice(1).map(it => {
    const tag = n => cdata((it.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`)) || [])[1] || '');
    const t = text(tag('title')), i = t.indexOf(': ');
    return job({
      source: 'wwr', sourceUrl: 'https://weworkremotely.com', id: tag('guid') || tag('link'),
      title: i > 0 ? t.slice(i + 2) : t, company: i > 0 ? t.slice(0, i) : '', url: text(tag('link')),
      posted: tag('pubDate'), location: tag('region') || tag('country'), type: tag('type'), description: tag('description'),
    });
  });
}

async function hn() {
  const s = await get('https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&hitsPerPage=5');
  const thread = s?.hits?.find(h => /who is hiring/i.test(h.title));
  if (!thread) return [];
  const c = await get(`https://hn.algolia.com/api/v1/search?tags=comment,story_${thread.objectID}&query=remote&hitsPerPage=1000`);
  return (c?.hits || []).filter(h => String(h.parent_id) === String(thread.objectID)).flatMap(h => {
    const first = text(String(h.comment_text || '').split(/<p>/i)[0]);
    if (/^\W*seeking\b/i.test(first)) return [];   // people looking for work, not job posts
    const parts = first.split('|').map(x => x.trim()).filter(Boolean);
    if (parts.length < 2) return [];                  // not the "Company | Role | Location" hiring format
    return job({
      source: 'hn', sourceUrl: `https://news.ycombinator.com/item?id=${thread.objectID}`, id: h.objectID,
      title: parts.find((x, i) => i > 0 && ROLE.test(x)) || parts[1] || 'See post', company: parts[0] || h.author,
      url: `https://news.ycombinator.com/item?id=${h.objectID}`, posted: h.created_at, location: first, description: h.comment_text,
    });
  });
}

async function ashby(slugs) {
  const out = [];
  for (const [slug, name] of Object.entries(slugs)) {
    const d = await get(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
    for (const j of d?.jobs || []) {
      if (j.isListed === false) continue;
      const loc = [j.location, ...(j.secondaryLocations || []).map(x => x.location)].filter(Boolean).join('; ');
      const sal = (j.compensation?.summaryComponents || []).find(c => /salary/i.test(c.compensationType || ''));
      out.push(job({
        source: 'ashby', sourceUrl: `https://jobs.ashbyhq.com/${slug}`, id: j.id, title: j.title, company: name,
        url: j.jobUrl, posted: j.publishedAt, location: (j.isRemote && !/remote/i.test(loc) ? 'Remote; ' : '') + loc,
        type: j.employmentType,
        pay: sal && (!sal.currencyCode || sal.currencyCode === 'USD') ? pay(sal.minValue, sal.maxValue, sal.interval) : null,
        payText: j.compensation?.compensationTierSummary || '', description: j.descriptionPlain,
      }));
    }
  }
  return out;
}

async function greenhouse(tokens) {
  const out = [];
  for (const [t, name] of Object.entries(tokens)) {
    const d = await get(`https://boards-api.greenhouse.io/v1/boards/${t}/jobs?content=true`);
    for (const j of d?.jobs || []) out.push(job({
      source: 'greenhouse', sourceUrl: `https://boards.greenhouse.io/${t}`, id: j.id, title: j.title, company: name,
      url: j.absolute_url, posted: j.first_published || j.updated_at, location: j.location?.name, description: j.content,
    }));
  }
  return out;
}

async function lever(slugs) {
  const out = [];
  for (const [s, name] of Object.entries(slugs)) {
    const d = await get(`https://api.lever.co/v0/postings/${s}?mode=json`);
    for (const j of Array.isArray(d) ? d : []) {
      const loc = j.categories?.location || '';
      const sr = j.salaryRange;
      out.push(job({
        source: 'lever', sourceUrl: `https://jobs.lever.co/${s}`, id: j.id, title: j.text, company: name, url: j.hostedUrl,
        posted: j.createdAt, location: (j.workplaceType === 'remote' && !/remote/i.test(loc) ? 'Remote; ' : '') + loc,
        type: j.categories?.commitment,
        pay: sr && (!sr.currency || sr.currency === 'USD') ? pay(sr.min, sr.max, sr.interval) : null,
        description: `${j.descriptionPlain || ''} ${j.additionalPlain || ''}`,
      }));
    }
  }
  return out;
}

// onlinejobs.ph: no API, so read the public search page (robots.txt allows it, asks for a 5 s crawl delay).
// It hides employer names and pays in PHP or USD, usually per month.
const OJ_TERMS = ['automation', 'n8n', 'zapier', 'make.com', 'gohighlevel', 'ai agent', 'ai automation'];
const PHP_PER_USD = 58;   // shortcut: fixed rate, update if the peso moves more than ~5%
function ojPay(s) {
  s = String(s || '');
  const n = [...s.matchAll(/(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k\b)?/gi)].map(m => num(m[1]) * (m[2] ? 1000 : 1)).filter(x => x > 0);
  if (!n.length) return null;
  const php = /php|₱|peso/i.test(s) || (!/\$|usd/i.test(s) && n[0] >= 10000);   // bare 40,000 is pesos, bare 1000 is USD
  const per = (s.match(/hour|\bhr\b|\/h\b|week|day|month|\bmo\b|p\/m|year|annual/i) || [''])[0].replace(/p\/m/i, 'month');
  const [a, b = 0] = n.map(x => php ? x / PHP_PER_USD : x);
  return pay(a, b, per);
}
function parseOj(html) {
  return html.split('<!-- Start -->').slice(1).flatMap(card => {
    const href = (card.match(/href="(\/jobseekers\/job\/[^"]+)"/) || [])[1];
    if (!href) return [];
    const title = (card.match(/<h4[^>]*>([\s\S]*?)<span/) || [])[1] || '';
    const salary = text((card.match(/<dd class="col">([\s\S]*?)<\/dd>/) || [])[1] || '');
    return job({
      source: 'onlinejobs', sourceUrl: 'https://www.onlinejobs.ph', id: href.split('-').pop(),
      title, company: 'onlinejobs.ph employer', url: `https://www.onlinejobs.ph${href}`,
      posted: (card.match(/Posted on ([\d-]+)/) || [])[1], location: 'Philippines (onlinejobs.ph)',
      type: (card.match(/class="badge [^"]*">([^<]+)</) || [])[1],
      pay: ojPay(salary), payText: /^(--|tbd|negotiable)?$/i.test(salary) ? '' : salary,
      description: ((card.match(/<div class="desc[^"]*">([\s\S]*?)(?:&#8230;|<a )/) || [])[1] || ''),
    });
  });
}
async function onlinejobs() {
  const out = [];
  for (const [i, q] of OJ_TERMS.entries()) {
    if (i) await new Promise(r => setTimeout(r, 5000));
    out.push(...parseOj(await get(`https://www.onlinejobs.ph/jobseekers/jobsearch?jobkeyword=${encodeURIComponent(q)}`, 'text') || ''));
  }
  return out;
}

// n8n community forum "Jobs" category (Discourse JSON, no key). Only [HIRING] posts; the rest are freelancers advertising.
async function n8nForum() {
  const d = await get('https://community.n8n.io/c/jobs/13.json');
  return (d?.topic_list?.topics || []).filter(t => !t.pinned && /^\s*\[?hiring\]?/i.test(t.title)).map(t => {
    const ex = text(t.excerpt || '');
    const field = k => (ex.match(new RegExp(`${k}:\\s*([^:]+?)(?=\\s+\\w[\\w /]*:|$)`, 'i')) || [])[1] || '';
    return job({
      source: 'n8nforum', sourceUrl: 'https://community.n8n.io/c/jobs/13', id: t.id,
      title: t.title.replace(/^\s*\[?hiring\]?\s*:?\s*/i, ''), company: field('Company(?:/project)?') || 'n8n forum poster',
      url: `https://community.n8n.io/t/${t.slug}/${t.id}`, posted: t.created_at,
      location: field('Location'), payText: field('Rate(?: / duration)?|Pay|Budget|Compensation'), description: `${t.title} ${ex}`,
    });
  });
}

// ---------- filters ----------
const ROLE = /automat|n8n|zapier|make\.com|integration|workflow|\bai\b|\bllm|\bagents?\b|agentic|gen ?ai|gpt|\brag\b|gohighlevel|highlevel|\bghl\b|solutions? (engineer|architect|consultant)|implementation|forward[- ]deployed|deployment engineer|customer engineer|voice|revops|chatbot|conversational|no-?code|low-?code|internal tools|prompt|support engineer|technical account manager|customer success (engineer|architect)|onboarding (engineer|specialist|manager)|developer (advocate|relations)|devrel|gtm (systems|ops|operations|engineer)|business systems|revenue operations|\bcrm\b|hubspot|marketing (ops|operations|automation)/i;
const NOT_ROLE = /\bintern(ship)?\b|account executive|sales development|\b[sb]dr\b|recruit|accountant|counsel|attorney|lawyer|nurse|teacher|tutor|\btrainer\b|annotat|\brater\b|evaluator|customer (service|support) (agent|rep|representative|specialist)|call cent|real estate (agent|sales)|insurance agent|travel agent|\bvp\b|vice president|\bchief\b|director|talent pool|ai training|ai community|\btester\b|reasoning (expert|specialist)|\bqa\b|quality assurance|test automation|\bsdet\b|research|jailbreak|task design|network engineer|hardware|firmware|embedded|voice actor|it support|devsecops/i;
const OPEN = /worldwide|anywhere|global|international|all countries|\bapac\b|asia|philippines|south ?east asia|utc ?\+ ?8|gmt ?\+ ?8/i;
// A region or language named in the title ("Support Engineer (EMEA)", "TAM - DACH", "(AU, NZ, SG)") restricts the job
// even when the location field says "Remote"; titles naming APAC/Asia/global stay open.
const T_OPEN = /\b(apac|apj|asia|global|worldwide|anywhere|philippines)\b/i;
const T_REGION = /\b(emea|amer|americas|north america|latam|us|usa|u\.s|united states|canada|uk|u\.k|europe|eu|dach|nordics|benelux|france|spain|italy|germany|german|french|spanish|japanese|japan|india|israel|australia|au|nz|new zealand|sg|singapore|london|berlin|paris|nyc|new york|san francisco|bay area|east|west|pst|est|cet)\b/i;
const PLAIN_REMOTE = /^(fully |100% )?remote( first| only| friendly)?\.?$/i;
const RESTRICT = /(must|need to|required to|should)\s+(be\s+)?(located|based|reside|residing|live|living)\s+(with)?in\s+(the\s+)?(us\b|u\.s\.|usa|united states|canada|uk\b|united kingdom|europe|eu\b|eea|germany|latam|latin america|north america)|\b(us|u\.s\.) citizens?(hip)? (only|required)|authori[sz]ed to work in the (us\b|u\.s\.|united states)|security clearance/i;
const HN_RESTRICT = /remote\s*\(?\s*(us|usa|u\.s\.|united states|eu|europe|uk|canada|north america|americas|us\s*\/\s*canada)\b/i;

function locClass(j) {
  const loc = j.location.trim();
  if (RESTRICT.test(j.description)) return 'restricted';
  if (j.source === 'onlinejobs') return 'open';   // the whole board hires Filipino workers; "EST shift" in titles is not a restriction
  if (j.source !== 'hn' && T_REGION.test(j.title) && !T_OPEN.test(j.title)) return 'restricted';
  if (j.source === 'hn') return HN_RESTRICT.test(loc) ? 'restricted' : OPEN.test(loc) ? 'open' : 'unclear';
  if (OPEN.test(loc)) return 'open';
  if (!loc || PLAIN_REMOTE.test(loc)) return 'unclear';
  return 'restricted';   // names a specific country, region or city
}

// ---------- main ----------
export { ROLE, NOT_ROLE, T_OPEN, T_REGION, locClass, payFromText, ojPay, parseOj, n8nForum };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

async function main() {
const companies = readJSON(p('companies.json'), {});
const seen = readJSON(p('state', 'seen.json'), {});
const today = new Date().toISOString().slice(0, 10);
const cutoff = Date.now() - WINDOW_DAYS * 864e5;

// ATS boards first: their pay and location data is the most reliable, so they win dedup.
const batches = await Promise.all([
  ashby(companies.ashby || {}), greenhouse(companies.greenhouse || {}), lever(companies.lever || {}),
  himalayas(), remoteok(), remotive(), wwr(), hn(), onlinejobs(), n8nForum(),
]);
const all = batches.flat();
const counts = { fetched: all.length, by_source: {} };
for (const j of all) counts.by_source[j.source] = (counts.by_source[j.source] || 0) + 1;

const drop = { role: 0, location: 0, old: 0, low_pay: 0, duplicate: 0, already_seen: 0 };
const keys = new Set(), kept = [];
for (const j of all) {
  const roleText = j.source === 'hn' ? `${j.title} ${j.description}` : j.title;
  if (!j.url || !ROLE.test(roleText) || NOT_ROLE.test(j.title)) { drop.role++; continue; }
  j.location_class = locClass(j);
  if (j.location_class === 'restricted') { drop.location++; continue; }
  if (j.posted && Date.parse(j.posted) < cutoff) { drop.old++; continue; }
  if (j.pay_max_usd_year != null && j.pay_max_usd_year < (j.source === 'onlinejobs' ? OJ_DROP_BELOW : PAY_DROP_BELOW)) { drop.low_pay++; continue; }
  if (keys.has(j.key) || keys.has(j.alt_key)) { drop.duplicate++; continue; }
  keys.add(j.key); keys.add(j.alt_key);
  if (seen[j.key] || seen[j.alt_key]) { drop.already_seen++; continue; }
  kept.push(j);
}

const STRONG = /automat|n8n|zapier|highlevel|\bghl\b|solutions?|implementation|forward[- ]deployed|voice|integration|\bagents?\b|agentic/i;
const prio = j => (j.pay_max_usd_year >= 100000 ? 2 : j.pay_max_usd_year == null ? 1 : 0) + (j.location_class === 'open' ? 1 : 0) + (STRONG.test(j.title) ? 1 : 0);
kept.sort((a, b) => prio(b) - prio(a) || String(b.posted || '').localeCompare(String(a.posted || '')));
const jobs = kept.slice(0, CAP);

const out = {
  generated: today, window_days: WINDOW_DAYS,
  counts: { ...counts, dropped: drop, new: kept.length, sent_to_agent: jobs.length, held_for_tomorrow: kept.length - jobs.length },
  source_errors: errors, jobs,
};
fs.mkdirSync(p('agent', 'inputs'), { recursive: true });
fs.writeFileSync(p('agent', 'inputs', 'candidates.json'), JSON.stringify(out, null, 1));
console.log(`fetched ${all.length} | new ${kept.length} | sent ${jobs.length} | held ${kept.length - jobs.length} | dropped ${JSON.stringify(drop)} | source errors ${errors.length}`);
if (errors.length) console.log('errors:\n  ' + errors.join('\n  '));
process.exit(all.length === 0 && errors.length ? 1 : jobs.length ? 0 : 3);
}
