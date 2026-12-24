import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyJobRegion, selectIndiaPreferredMix } from '../dist/lib/indiaPreference.js';
import {
  fetchNaukriJobs,
  parseIndeedRssXml,
  parseInternshalaHtml,
  parseNaukriApiJson,
  parseTimesJobsHtml,
  parseUnstopJson,
} from '../dist/scrapers/indiaBoards.js';
import { jobicyIndia } from '../dist/scrapers/remote.js';

test('classifyJobRegion distinguishes India, Worldwide-eligible, and Foreign-only roles accurately', () => {
  assert.equal(classifyJobRegion({ location: 'Bengaluru, Karnataka' }), 'INDIA');
  assert.equal(classifyJobRegion({ location: 'Remote - IN' }), 'INDIA');
  assert.equal(classifyJobRegion({ attribution: 'Naukri', applyUrl: 'https://www.naukri.com/job-listings-1', location: '' }), 'INDIA');
  assert.equal(classifyJobRegion({ location: 'Indianapolis, IN' }), 'FOREIGN');
  assert.equal(classifyJobRegion({ location: 'San Francisco, CA' }), 'FOREIGN');
  assert.equal(classifyJobRegion({ location: 'Worldwide excluding India' }), 'FOREIGN');
  assert.equal(classifyJobRegion({ location: 'Worldwide' }), 'GLOBAL_ELIGIBLE');
  assert.equal(classifyJobRegion({ location: 'Remote (Global)' }), 'GLOBAL_ELIGIBLE');
});

test('selectIndiaPreferredMix enforces up to 90% India preference and interleaved distribution', () => {
  const richPool = [
    ...Array.from({ length: 100 }, (_, i) => ({ id: `in-${i}`, location: 'Bengaluru, India' })),
    ...Array.from({ length: 50 }, (_, i) => ({ id: `gl-${i}`, location: 'Worldwide' })),
    ...Array.from({ length: 20 }, (_, i) => ({ id: `us-${i}`, location: 'San Francisco, CA' })),
  ];

  const top100 = selectIndiaPreferredMix(richPool, j => classifyJobRegion(j), { limit: 100, targetIndiaRatio: 0.9 });
  assert.equal(top100.length, 100);
  assert.equal(top100.filter(j => classifyJobRegion(j) === 'INDIA').length, 90);
  assert.equal(top100.filter(j => classifyJobRegion(j) === 'GLOBAL_ELIGIBLE').length, 10);
  assert.equal(top100.filter(j => classifyJobRegion(j) === 'FOREIGN').length, 0);

  // Even when only 50 India and 50 Worldwide exist, global slots stay capped so India remains >= 90%.
  const equalPool = [
    ...Array.from({ length: 50 }, (_, i) => ({ id: `in-${i}`, location: 'Bengaluru, India' })),
    ...Array.from({ length: 50 }, (_, i) => ({ id: `gl-${i}`, location: 'Worldwide' })),
  ];
  const balanced50 = selectIndiaPreferredMix(equalPool, j => classifyJobRegion(j), { limit: 100, targetIndiaRatio: 0.9 });
  assert.equal(balanced50.length, 55);
  assert.equal(balanced50.filter(j => classifyJobRegion(j) === 'INDIA').length, 50);
  assert.equal(balanced50.filter(j => classifyJobRegion(j) === 'GLOBAL_ELIGIBLE').length, 5);

  const smallIndia = [
    ...Array.from({ length: 9 }, (_, i) => ({ id: `in-${i}`, location: 'Pune' })),
    ...Array.from({ length: 25 }, (_, i) => ({ id: `gl-${i}`, location: 'Anywhere' })),
  ];
  const smallMix = selectIndiaPreferredMix(smallIndia, j => classifyJobRegion(j), { limit: 100, targetIndiaRatio: 0.9 });
  assert.equal(smallMix.length, 10);
  assert.equal(smallMix.filter(j => classifyJobRegion(j) === 'INDIA').length, 9);
  assert.equal(smallMix.filter(j => classifyJobRegion(j) === 'GLOBAL_ELIGIBLE').length, 1);

  const emptyIndia = selectIndiaPreferredMix(
    [{ id: 'gl-1', location: 'Worldwide' }],
    j => classifyJobRegion(j),
    { limit: 10, allowGlobalFallbackWhenEmpty: true },
  );
  assert.equal(emptyIndia.length, 1);
});

test('Naukri, Indeed India, Unstop, Internshala, and TimesJobs parsers extract structured Indian job listings', () => {
  const naukri = parseNaukriApiJson({
    jobDetails: [{
      title: 'Frontend Engineer',
      companyName: 'Razorpay',
      jdURL: '/job-listings-frontend-engineer-razorpay-bengaluru-123',
      tagsAndSkills: 'React, TypeScript, Next.js',
      jobDescription: 'Build payment checkout UIs.',
      placeholders: [
        { type: 'experience', label: '1-3 Yrs' },
        { type: 'salary', label: '14-20 Lacs PA' },
        { type: 'location', label: 'Bengaluru' },
      ],
    }],
  });
  assert.equal(naukri.length, 1);
  assert.equal(naukri[0].company, 'Razorpay');
  assert.equal(naukri[0].location, 'Bengaluru');
  assert.equal(naukri[0].applyUrl, 'https://www.naukri.com/job-listings-frontend-engineer-razorpay-bengaluru-123');
  assert.equal(naukri[0].attribution, 'Naukri');
  assert.equal(naukri[0].compensation, '14-20 Lacs PA');

  const indeed = parseIndeedRssXml(`
    <rss><channel><item>
      <title><![CDATA[Backend Developer - Cred - Bengaluru, Karnataka]]></title>
      <link>https://in.indeed.com/viewjob?jk=abc123</link>
      <source>CRED</source>
      <description><![CDATA[Work on high throughput Node.js & PostgreSQL services. ₹18–26 LPA]]></description>
    </item></channel></rss>
  `);
  assert.equal(indeed.length, 1);
  assert.equal(indeed[0].role, 'Backend Developer');
  assert.equal(indeed[0].company, 'CRED');
  assert.equal(indeed[0].attribution, 'Indeed India');
  assert.ok(indeed[0].skills.includes('Node.js'));

  const unstop = parseUnstopJson({
    data: {
      data: [{
        title: 'SDE Intern',
        seo_url: 'https://unstop.com/internships/sde-intern-flipkart-999',
        end_date: new Date(Date.now() + 86400000 * 10).toISOString(),
        organisation: { name: 'Flipkart' },
        filters: [{ name: 'Python' }, { name: 'Django' }],
        jobDetail: {
          locations: ['Bengaluru'],
          min_salary: 40000,
          max_salary: 50000,
          currency: 'INR',
          workplace_type: 'Hybrid',
          min_experience: 0,
          max_experience: 1,
        },
      }, {
        title: 'Expired Role',
        seo_url: 'https://unstop.com/jobs/expired-1',
        end_date: '2020-01-01T00:00:00Z',
        organisation: { name: 'OldCo' },
      }],
    },
  });
  assert.equal(unstop.length, 1);
  assert.equal(unstop[0].company, 'Flipkart');
  assert.equal(unstop[0].attribution, 'Unstop');
  assert.equal(unstop[0].workMode, 'HYBRID');
  assert.equal(unstop[0].experienceLevel, 'INTERN');

  const internshala = parseInternshalaHtml(`
    <div class="individual_internship" data-href="/job/detail/react-developer-at-groww123">
      <a class="job-title-href" href="/job/detail/react-developer-at-groww123">React Developer</a>
      <p class="company-name">Groww</p>
      <div class="locations"><a class="location_link">Bengaluru, Work from home</a></div>
      <span class="stipend">₹ 10,00,000 - 15,00,000 /year</span>
    </div>
  `);
  assert.equal(internshala.length, 1);
  assert.equal(internshala[0].company, 'Groww');
  assert.equal(internshala[0].attribution, 'Internshala');
  assert.equal(internshala[0].applyUrl, 'https://internshala.com/job/detail/react-developer-at-groww123');
  assert.equal(internshala[0].remote, true);

  const timesjobs = parseTimesJobsHtml(`
    <li class="clearfix job-bx wht-shd-bx">
      <h2><a href="https://www.timesjobs.com/job-detail/node-engineer-99">Node.js Engineer</a></h2>
      <h3 class="joblist-comp-name">Zomato (More Jobs)</h3>
      <li><i class="material-icons">card_travel</i>2 - 4 yrs</li>
      <li><i class="material-icons">location_on</i><span>Gurugram</span></li>
      <span class="srp-skills"><span class="srpholder">Node.js, TypeScript, Redis</span></span>
      <ul class="list-job-dtl"><li>Build distributed delivery APIs.</li></ul>
    </li>
  `);
  assert.equal(timesjobs.length, 1);
  assert.equal(timesjobs[0].company, 'Zomato');
  assert.equal(timesjobs[0].location, 'Gurugram');
  assert.equal(timesjobs[0].attribution, 'TimesJobs');
});

test('fetchNaukriJobs falls back cleanly to public indexed search when direct API returns HTTP 403', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    const u = String(url);
    if (u.includes('naukri.com/jobapi')) {
      return new Response('Forbidden', { status: 403 });
    }
    if (u.includes('html.duckduckgo.com')) {
      return new Response(`
        <div class="result results_links results_links_deep web-result">
          <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.naukri.com%2Fjob-listings-react-engineer-meesho-bengaluru-2-to-4-years-88">React Engineer - Meesho - Bengaluru</a>
          <a class="result__snippet">Hiring React &amp; TypeScript engineers in Bengaluru, 2-4 years experience.</a>
        </div>
      `, { status: 200 });
    }
    return new Response('', { status: 404 });
  });

  const rows = await fetchNaukriJobs('react engineer');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].company, 'Meesho');
  assert.equal(rows[0].location, 'Bengaluru');
  assert.equal(rows[0].attribution, 'Naukri');
});

test('jobicyIndia fetches India-filtered feed with clean metadata', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.match(String(url), /geo=india/);
    return Response.json({
      jobs: [{
        url: 'https://jobicy.com/jobs/123-react-india',
        jobTitle: 'Senior React Developer',
        companyName: 'RemoteCo',
        jobGeo: 'India',
        jobLevel: 'Senior',
        jobExcerpt: 'Remote TypeScript role across India.',
      }],
    });
  });

  const rows = await jobicyIndia.load();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].location, 'India');
  assert.equal(rows[0].attribution, 'Jobicy');
});
