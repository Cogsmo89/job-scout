// node --test   (no packages) — checks the fetch filters and the deterministic grader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ROLE, NOT_ROLE, T_OPEN, T_REGION, payFromText, ojPay, parseOj, parseForum, parseFreelancer, parseJsearch, parseIndeed, locClass, isApplied } from './fetch.mjs';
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

test('JSearch: remote jobs go to the agent as plain Remote, on-site keep their country, PHP pay ignored', () => {
  const [r, o, ph] = parseJsearch({ data: [
    { job_id: 'a1', job_title: 'AI Automation Engineer', employer_name: 'Acme', job_apply_link: 'https://acme.io/jobs/1', job_is_remote: true,
      job_country: 'US', job_posted_at_datetime_utc: '2026-11-20T00:00:00.000Z', job_min_salary: 60, job_max_salary: 80, job_salary_period: 'HOUR',
      job_description: 'Build n8n flows.', job_publisher: 'LinkedIn' },
    { job_id: 'b2', job_title: 'Automation Engineer', employer_name: 'Beta', job_apply_link: 'https://beta.io/2', job_is_remote: false,
      job_city: 'Austin', job_state: 'TX', job_country: 'US', job_description: 'On-site.' },
    { job_id: 'c3', job_title: 'n8n Developer', employer_name: 'Cebu Co', job_apply_link: 'https://c.ph/3', job_is_remote: true,
      job_country: 'PH', job_min_salary: 80000, job_max_salary: 120000, job_salary_period: 'MONTH', job_salary_currency: 'PHP' },
  ] });
  assert.deepEqual([r.id, r.location, r.posted, r.pay_max_usd_year, r.description], ['jsearch:a1', 'Remote', '2026-11-20', 80 * 2080, 'Build n8n flows. (listed on LinkedIn)']);
  assert.equal(locClass(r), 'unclear');                       // agent decides from the description
  assert.equal(locClass(o), 'restricted');                    // "Austin, TX, United States"
  assert.deepEqual([locClass(ph), ph.pay_max_usd_year], ['open', null]);
  assert.deepEqual(parseJsearch(null), []);
  assert.deepEqual(parseJsearch({ data: [{ job_id: 'jl', job_publisher: 'JobLeads', job_apply_link: 'https://www.jobleads.com/us/job/x' },
    { job_id: 'jl2', job_publisher: 'LinkedIn', job_apply_link: 'https://www.jobleads.com/us/job/y' }] }), []);   // JobLeads dropped
  assert.equal(parseJsearch({ data: { jobs: [{ job_id: 'v2', job_title: 'x', job_is_remote: true }], cursor: 'c' } })[0].id, 'jsearch:v2');  // /search-v2 shape
});

test('Indeed: connector markdown parsed; remote kept, city restricted, PH remote open, ids stable across searches', () => {
  const block = (id, t, c, loc, comp, url) => `**Job Title:** ${t}\n **Job Id:** ${id}\n **Company:** ${c}\n **Location:** ${loc}\n **Posted on:** November 15, 2026\n **Job Type:** Full-time\n **Compensation:** ${comp}\n **View Job URL:** ${url}\n`;
  const [r, city] = parseIndeed(block('JOBSEARCH_1', 'AI & Automation Specialist', 'Acme', 'Remote', '$120,000 - $140,000 a year', 'https://to.indeed.com/a1')
    + block('JOBSEARCH_2', 'Automation Engineer', 'Beta', 'Cleveland, OH', 'N/A', 'https://to.indeed.com/a2'), 'US');
  assert.deepEqual([r.title, r.location, r.posted, r.pay_min_usd_year, r.pay_max_usd_year, locClass(r)], ['AI & Automation Specialist', 'Remote', '2026-11-15', 120000, 140000, 'unclear']);
  assert.equal(locClass(city), 'restricted');
  assert.equal(city.pay_max_usd_year, null);
  const [ph] = parseIndeed(block('JOBSEARCH_3', 'Voice AI Engineer', 'None', 'Work from Home', 'Php70,000.00 per month', 'https://to.indeed.com/a3'), 'PH');
  assert.deepEqual([ph.company, locClass(ph), ph.pay_max_usd_year], ['', 'open', null]);   // PHP pay not read as USD
  const [again] = parseIndeed(block('JOBSEARCH_99', 'AI & Automation Specialist', 'Acme', 'Remote', 'N/A', 'https://to.indeed.com/zz'), 'US');
  assert.equal(again.id, r.id);   // new Job Id and short link, same job
  assert.deepEqual(parseIndeed('', 'US'), []);
});

test('applied list matches company or title, ignoring case, spaces and URL parts', () => {
  const list = ['Example Company', 'Example Project', ''];
  assert.ok(isApplied({ company: 'https://www.examplecompany.com', title: 'AI & Automation Specialist' }, list));
  assert.ok(isApplied({ company: 'onlinejobs.ph employer', title: 'AI Automation Engineer - Example Project' }, list));
  assert.ok(!isApplied({ company: 'Acme', title: 'AI Automation Engineer' }, list));   // empty entry matches nothing
  assert.ok(!isApplied({ company: 'Acme', title: 'x' }, []));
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

test('forum parser keeps client posts, drops pinned, [For Hire] and self-pitches', () => {
  const t = (id, title, excerpt, pinned = false) => ({ id, slug: 's', title, excerpt, pinned, created_at: '2026-12-01T00:00:00Z' });
  const jobs = parseForum({ topic_list: { topics: [
    t(1, 'Welcome to Hire a Pro', 'Rules', true),
    t(2, '[For Hire] Fix one Make scenario from $39', 'I fix broken scenarios'),
    t(3, 'Integration engineer for Make SDK apps', 'Hi everyone, I’m Katerina, an integration engineer'),
    t(4, 'Synexa | AI document automation', 'Hi! We’re Synexa, an automation studio'),
    t(5, 'Integration from WPForms to Capsule CRM', 'My client has started using WPForms'),
    t(6, 'Long-Term Airtable + Make Specialist ($18–$25/hr)', 'We’re looking for an experienced Airtable expert'),
  ] } }, 'makeforum', 'https://community.make.com');
  assert.deepEqual(jobs.map(j => j.id), ['makeforum:5', 'makeforum:6']);
  assert.equal(jobs[0].url, 'https://community.make.com/t/s/5');
});

test('freelancer parser drops small fixed gigs, annualizes hourly, converts currency', () => {
  const p = (id, type, min, max, rate = 1) => ({ id, title: 'n8n AI agent build', seo_url: `x/${id}`, type, budget: { minimum: min, maximum: max },
    currency: { exchange_rate: rate }, time_submitted: 1796096650, description: 'Build it', bid_stats: { bid_count: 12 } });
  const jobs = parseFreelancer({ result: { projects: [p(1, 'fixed', 30, 250), p(2, 'fixed', 1500, 3000), p(3, 'hourly', 40, 60), p(4, 'fixed', 30000, 60000, 0.012)] } });
  assert.deepEqual(jobs.map(j => j.id), ['freelancer:2', 'freelancer:3', 'freelancer:4']);   // 60,000 INR ≈ $720 clears $500
  assert.equal(jobs[1].pay_max_usd_year, 124800);
  assert.equal(jobs[0].pay_max_usd_year, null);
  assert.equal(locClass(jobs[0]), 'open');
});
