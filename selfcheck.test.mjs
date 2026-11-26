// node --test   (no packages) — checks the fetch filters and the deterministic grader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLE, NOT_ROLE, T_OPEN, T_REGION, payFromText, ojPay, parseOj } from './fetch.mjs';
import { grade } from './validate.mjs';

test('role filter keeps fits and drops junk', () => {
  const ok = t => ROLE.test(t) && !NOT_ROLE.test(t);
  for (const t of ['AI Automation Expert (n8n / Make / Zapier / AI Agents)', 'Support Engineer (Contract)', 'Technical Account Manager',
    'GTM Systems Architect - APAC', 'Forward Deployed Engineer', 'Revenue Operations Manager', 'AI Automation Specialist (Claude + Google Workspace) for Real Estate Agency']) assert.ok(ok(t), t);
  assert.ok(NOT_ROLE.test('Real Estate Agent (AI tools)'));
  for (const t of ['Senior Magento Developer', 'AI QA Trainer – LLM Evaluation', 'Senior QA Automation Engineer',
    'Member of Technical Staff, Cortex Lab (applied AI research)', 'Staff Network Engineer (AI Infrastructure)', 'Account Executive (GTME - SMB)']) assert.ok(!ok(t), t);
});

test('region named in the title restricts, APAC/global does not', () => {
  const restricted = t => T_REGION.test(t) && !T_OPEN.test(t);
  for (const t of ['Web Developer: WordPress & HubSpot (U.S. Based, Remote Contractor)', 'Support Engineer (EMEA)',
    'Technical Account Manager- DACH', 'Customer Solution Architect (AU, NZ, SG)', 'Customer Success Architect - East']) assert.ok(restricted(t), t);
  for (const t of ['Support Engineer (APAC - Weekends)', 'Lead Solutions Engineer', 'AI Automation Expert (n8n / Make / Zapier / AI Agents)']) assert.ok(!restricted(t), t);
});

test('pay text is annualized', () => {
  assert.deepEqual([payFromText('$100k-150k').min, payFromText('$100k-150k').max], [100000, 150000]);
  assert.equal(payFromText('$60 - $90 per hour').max, 90 * 2080);
  assert.equal(payFromText('$7,000-11,000/month').max, 132000);
  for (const t of ['raised $180m in funding', 'a $1.5B valuation', '$50 million Series B', 'backed by $12M']) assert.equal(payFromText(t), null, t);
  assert.equal(payFromText('Raised $180m. Salary $120k-$150k').max, 150000);
});

test('onlinejobs.ph salaries: PHP vs USD, monthly default', () => {
  const max = s => ojPay(s)?.max ?? null;
  assert.equal(max('Php 160,000- 220,000 monthly'), Math.round(220000 / 58 * 12));
  assert.equal(max('35,000 PHP to 50,000 PHP'), Math.round(50000 / 58 * 12));
  assert.equal(max('40,000'), Math.round(40000 / 58 * 12));   // bare big number = pesos
  assert.equal(max('1000-1200'), 14400);                       // bare small number = USD/month
  assert.equal(max('$2500 per month'), 30000);
  assert.equal(max('$5/HR + Bonus'), 5 * 2080);
  assert.equal(max('$4-5 per hour, by experience'), 5 * 2080);
  for (const s of ['--', 'TBD', 'Negotiable', '']) assert.equal(ojPay(s), null, s);
  const [j] = parseOj('<!-- Start --><a href="/jobseekers/job/ai-automation-dev-123"><h4 class="x">AI Automation Dev <span class="badge full-time">Full Time</span></h4><em>Posted on 2026-11-24 10:37:23</em><dd class="col">$2500 per month</dd><div class="desc fs-14">Build n8n flows&#8230; <a href="#">See More</a></div>');
  assert.deepEqual([j.title, j.url, j.posted, j.pay_max_usd_year, j.description], ['AI Automation Dev', 'https://www.onlinejobs.ph/jobseekers/job/ai-automation-dev-123', '2026-11-24', 30000, 'Build n8n flows']);
});

const cand = { jobs: [
  { id: 'a', title: 'AI Automation Engineer', company: 'X', url: 'https://x.io/a', location: 'Worldwide', pay_text: '$120k', pay_max_usd_year: 120000, description: 'Remote, open to all countries.' },
  { id: 'b', title: 'Solutions Engineer', company: 'Y', url: 'https://y.io/b', location: '', pay_text: '', pay_max_usd_year: null, description: 'Must be located in the United States.' },
] };
const good = [
  { id: 'a', score: 88, eligibility: 'yes', eligibility_evidence: 'Remote, open to all countries.', pay_verdict: 'meets', reason: 'r', red_flags: [] },
  { id: 'b', score: 20, eligibility: 'no', eligibility_evidence: 'Must be located in the United States', pay_verdict: 'unknown', reason: 'r', red_flags: [] },
];
const summary = '# Job scout\n\n1. **88** · AI Automation Engineer · X\n   https://x.io/a\n   why\n2. **20** · Solutions Engineer · Y\n   https://y.io/b\n   why\n';

test('grader passes a correct run', () => {
  const g = grade(cand, JSON.stringify(good), summary);
  assert.ok(g.overall_pass, g.feedback);
});

test('grader fails each broken criterion', () => {
  const fail = (scores, sum = summary) => grade(cand, JSON.stringify(scores), sum).criteria.filter(c => !c.pass).map(c => c.criterion[0]);
  assert.deepEqual(fail([good[0]]), ['1', '5']);                                                     // missing id (summary now lists too many)
  assert.deepEqual(fail([good[0], { ...good[1], eligibility_evidence: 'US only' }]), ['2']);          // invented quote
  assert.deepEqual(fail([{ ...good[0], pay_verdict: 'below' }, good[1]]), ['3']);                     // 70+ with pay below
  assert.deepEqual(fail([good[0], { ...good[1], pay_verdict: 'below' }]), ['4']);                     // no pay but not unknown
  assert.deepEqual(fail(good, summary.replace('https://y.io/b', 'https://y.io/b?ref=1')), ['5']);    // URL altered
  assert.equal(grade(cand, 'not json', summary).overall_pass, false);
});
