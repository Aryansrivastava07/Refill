# India job discovery for Referfill

Proposed architecture, 14 December 2026. The unit of success is an eligible, open requisition a candidate can actually find and act on. Measure discovery lag, coverage and erroneous exclusions separately. The design runs with zero generative AI calls.

### Running the discovery implementation

Apply the Prisma migrations before updating the API or scheduled workers. The discovery migration requires PostgreSQL with pg_trgm available. It backfills occupational suppression on shared records, installs a trigger for future imports, and creates the search index and observation table. For a large existing database, schedule the migration during a maintenance window for the backfill and index build.

The scheduled Python profiles rotate queries and ATS tenants. The supplementary feed job runs the enabled Internshala, TimesJobs, Himalayas, Remotive and Jobicy collectors. Configure the optional Actions secret `SERPAPI_API_KEY` for Google Jobs index discovery, and the repository variable `COMPANY_JOB_SITEMAPS` with comma-separated HTTPS employer job sitemaps. Indexed board links are recorded as unverified observations. Recognized employer ATS tenants are checked using the direct collector. A key alone cannot establish full portal coverage.

Run `python -m worker.cli trace-url "<public posting URL>"` to inspect collected source decisions and matching public catalogue rows. The trace uses exact stored URLs. Collection enrichment defaults to zero model calls. Employer verification and digest delivery can be exercised independently of a candidate's Gmail account.

## What to take from Hopin and Meta

Hopin describes two inputs across its product: board and company listings, and openings announced in a hiring manager's feed. Its recruiter-post careers site screens for scams, checks the poster where possible, merges duplicates and removes entries by the stated deadline or after 45 days. Hopin describes these outcomes publicly. Its documents do not establish its private vendors, ranking formula or measured recall. Referfill should adopt source attribution, expiry and actionable destinations while keeping its broader experience range. [Hopin developer overview](https://www.hopinjobs.com/docs) · [Hopin Careers methodology](https://hopincareers.com/how-it-works)

Adopt Meta's employer-first collection, licensed search-index discovery for restricted boards, regional role aliases, reusable profile and hard eligibility gates. Treat search snippets as leads. Index delay, missing fields, provider quotas and login-only posts limit coverage. A short recruiter post or undisclosed salary can still describe a real opening. Store missing fields as unknown. Measure coverage against an independent sample.

## Where openings can disappear today

| Stage | Evidence in this checkout | Change |
|---|---|---|
| Collection | The six-hour Python profile repeats the first four junior queries and first four hubs. Each board/query/hub requests 25 results. The frequent ATS profile takes the same first 15 Greenhouse, 10 Lever and 8 Ashby tenants. | Persist the due time and last successful page per tenant or query partition. Reserve a budget for unseen employers and underserved regions. |
| Source access | JobSpy attempts Glassdoor only when proxies are configured. Internshala and TimesJobs have TypeScript adapters outside the scheduled Python profiles. | Record the actual collection method and last successful observation for each source. Route restricted boards through a contracted feed or licensed search provider. |
| Persistence | Telegram advances its watermark during collection. The runner writes canonical jobs later. A crash between those operations can lose posts. | Commit observations and cursor together, then replay parsing independently. |
| Identity | The Python dedup hash groups employer, normalized role and city. Two teams hiring for the same title in one city can have different requisitions. | Use employer requisition identity where available and retain every source observation. |
| Retrieval | NL search loads the newest 500 open rows by scrape time before ranking. Browse paginates within 600 rows. Queue fallback selects 400 recent rows. A positive local NL match can end the search there. | Apply indexed filters and lexical retrieval over the full active catalogue, then rank and paginate. |
| Eligibility | The Python canonicalizer allows remote roles through even when India eligibility is false. The working-tree matcher already checks location, work mode, experience, role adjacency and stretch preferences. | Carry explicit country evidence into publication and reuse the existing matcher across personalised surfaces. |

Implementation references: [source schedule](../.github/workflows/scheduler.yml), [JobSpy](../worker/crawlers/jobspy_crawler.py), [ATS](../worker/crawlers/ats_crawler.py), [Telegram](../worker/crawlers/telegram_crawler.py), [runner](../worker/pipeline/runner.py), [search](../api/src/lib/nlSearch.ts), [queue](../api/src/lib/queue.ts), [match rules](../api/src/lib/matching.ts).

## Collection and publication

    Source registry → due tasks → adapter → immutable source observations
                                                ↓
    Public search ← active jobs ← eligibility + identity + availability
                         ↓                      ↑
                 personal matching       verifier and replay
                         ↓
                 queue, digest, apply

| Source family | Initial coverage targets | Method and publication evidence |
|---|---|---|
| Employer ATS | Existing Greenhouse, Lever, Ashby. Expand to SmartRecruiters, Workable and employer-authorised feeds. | Start at the employer's verified careers domain, discover its actual tenant, persist tenant ID, region and requisition IDs. Fetch complete paginated inventories where supported. [Greenhouse](https://docs.greenhouse.io/job-board.html) · [Lever](https://github.com/lever/postings-api) |
| Enterprise and custom career sites | Workday, Oracle Recruiting/Taleo, SAP SuccessFactors, Darwinbox, custom startup and Indian IT services sites | Prefer an employer feed, sitemap and individual job-page structured data. Maintain tenant-specific capabilities and fixtures. Where access allows, a bounded renderer handles JS-only pages. Extract job ID, deadline, location restrictions and employer apply URL. [JobPosting fields](https://developers.google.com/search/docs/appearance/structured-data/job-posting) |
| Large boards | Naukri, Glassdoor India, LinkedIn Jobs, Indeed India, foundit, TimesJobs | Partner inventory where available. Otherwise use a licensed Jobs/search-index provider and domain-scoped queries. Record provider job ID, indexed URL and observation time. Resolve to employer requisition or authorised board detail. An index hit alone cannot verify an opening. [Example provider interface](https://serpapi.com/google-jobs-api) |
| Campus, startup and specialist boards | Internshala, Unstop, Superset, Wellfound, Cutshort, Instahyre, Hirist, iimjobs, YC jobs | Enrol each through the same registry. Use supported feeds or permitted public pages according to actual access. Otherwise use index discovery. Model internship stipend, duration and batch eligibility separately. |
| Other India and remote sources | National Career Service, apprenticeship portals, regional boards, Remote OK, We Work Remotely | Apply the same occupational policy. Store explicit India eligibility, timezone constraints, employer and application method. Preserve unknown country eligibility for later verification. |
| Social and hidden jobs | Allowlisted public Telegram hiring channels, founder/recruiter LinkedIn posts, employer submissions and existing shared-post capture | Record channel and message ID, edit time, original post, employer evidence and application instructions. Distinguish a source permalink, an email application and a direct application URL. Keep private captures owner-scoped. |

Register each source as planned, active, degraded or suspended, with access method, allowed use/retention, pagination semantics, verified employer domain, assigned budget and expected cadence. A portal name on the list means planned coverage. Promote it to active after a representative successful crawl and a closure test. A rejected request pauses that adapter and exposes a coverage gap.

Seed employers from the existing tenant list. Grow it by extracting employer career domains from verified postings, submissions and missing-job reports. Revalidate domain-to-tenant links periodically. Rotate search queries across role family, aliases, seniority, city cluster and India-remote. Include all-India and location-independent partitions so small cities survive. Cache identical provider queries for an initial six hours subject to provider terms. Schedule under-covered partitions before repeating successful ones. Rank sources by incremental unique eligible jobs, lag and cost per new job.

## Storage and failure recovery

Use the existing Postgres database, Python workers and Express API. Proposed additions:

| Record | Key and responsibility |
|---|---|
| Source, CrawlPartition, CrawlRun | Partition by tenant, channel or normalized query. Track lease expiry, cursor, next due time, HTTP result, completeness and page counts. Enforce one active lease per partition. |
| SourcePosting, Observation | Unique source + external ID, with canonical source URL as fallback. Version by content hash. Store first/last seen, original post time, fetch time, evidence fields, expiry and payload reference subject to retention rights. |
| JobLead, JobSource | Preserve existing JobLead IDs for saved jobs. Many observations may support one canonical job. Store preferred apply route, requisition identity, policy version, visibility reason, verified time and country evidence. |
| PublicationEvent, delivery ledger | Commit canonical changes and an outbox row together. Consumers idempotently refresh search, caches and queues. A unique user/job/digest-window key prevents repeat notifications. |

Fetch pages outside DB transactions. In a short transaction upsert observations, enqueue parse work and advance that page's cursor. Retries are safe after timeouts or worker loss. Lease tasks with SKIP LOCKED, exponential backoff, Retry-After handling and a per-source concurrency budget. Put permanent parse failures in a replay queue with fixture and parser version. Detect truncated pagination or abnormal zero counts before marking a snapshot complete. Keep an overlap window for edited or late posts.

Resolve identity in order: verified employer + requisition ID, canonical employer application URL, then candidate pairs from employer aliases, role, team, location and text similarity. Strip tracking parameters only, preserving requisition and tenant parameters. Conflicting requisition IDs remain distinct. Ambiguous pairs stay separate for review. Prefer employer detail for requirements and apply route, preserve the earliest evidenced post date and all provenance. Reposted timestamps alone cannot reopen a closed employer requisition.

## Catalogue policy and purge

Classify **the occupation performed**. Exclude clinical care, medical coding, clinical laboratory and pharmaceutical-practice roles, and hardware roles such as PCB design, VLSI verification and electronics repair. Retain software, data, product and other eligible work at hospitals, chipmakers and device companies. Backend engineer at a hospital and React developer at a semiconductor company both pass. “Medical insurance” in benefits carries zero occupational weight. Firmware, biomedical software and mixed hardware/software titles require duty-level evidence. A bare “Engineer” stays unresolved. Scope assumption: other job families stay available subject to existing preferences.

Apply one versioned rule set to both ingestion languages, live web results, replays and existing inventory. Start with structured occupation codes, token-boundary title phrases and corroborating duties. Store the matched phrase, field and reason. Withhold ambiguous jobs for review. For the initial purge, dry-run over global records, report counts and sampled IDs by reason, then backfill visibility in small idempotent batches. Use the same predicate in browse, search, vector shortlists, queues and unsent digests. Invalidate caches immediately on suppression. Preserve saved/applied history and private captures. Replaying a corrected policy restores visibility without recreating IDs.

Availability is independent of occupation. Close on explicit employer closure, elapsed deadline or verified 404/410 for the requisition. Detect redirects to a generic careers home and closed-page text even on HTTP 200. A timeout, block or incomplete crawl means unknown. Require two complete snapshots before inferring closure from disappearance. An employer confirmation overrides a stale board copy. Give email-only social posts a short configurable verification window, initially seven days. Age alone need not retire a role that an employer still verifies as open. Quarantine fee-to-apply, paid-training and impersonation signals with evidence.

## Retrieval, matching and applications

Index published records in Postgres using full-text GIN, normalized title and city aliases, plus B-tree indexes for active location, job type, seniority and time. Translate the existing plain-language search into typed predicates. Retrieve lexical and exact alias matches over the whole eligible corpus. Optionally union local pgvector neighbours for recall, then rerank deterministically. Apply eligibility before each candidate limit. Use stable keyset pagination with a snapshot watermark and ID tie-breaker. A cache key includes normalized filters, policy/index version and profile version when personalised.

Keep public browsing login-free. Personal preferences cover 2–3 target roles, experience, skills, cities, remote/hybrid, job type, salary or stipend, company type and digest cadence. Separate required preferences from preferences used to sort. Keep annual INR salary separate from monthly stipend. Unknown pay can appear in normal results with disclosure. An explicit minimum-pay filter requires evidence.

Reuse the current matcher and its required-versus-preferred skill parsing. First gate explicit experience bounds, accepted roles, India eligibility and hard location/work-mode requirements. A candidate with one year never sees a mandatory three-year opening in recommendations even with perfect skills. A two-year minimum may pass only under the stretch setting, with the shortfall visible. Preserve support for overqualification and optional adjacent roles. An exact-skill preference or literal public search can be changed independently of the catalogue. Only surviving jobs receive a score. Evaluate Meta's 50/25/15/10 weighting as a challenger against existing ranking on labelled queries. Compare top-five relevance and rejection reasons before changing the weights. Return matched requirements, gaps, freshness and apply route with each result.

Use the same eligible result set for an immediate top ten or an opt-in top-five digest at the user's local time. Store seen/delivered jobs and recheck eligibility at dispatch. Generative enrichment stays disabled by default. Regex, dictionaries, structured fields and deterministic templates cover extraction and explanations. If evaluated later, isolate enrichment in a bounded offline queue. A generated field cannot establish India eligibility, create a recruiter address or override closure.

Discovery emits an application method: employer URL, board form, verified recruiting email, or source instructions. For the Gmail experience, request send access at the first email application. Show the exact recipient, role, editable message and chosen résumé before send. Keep encrypted revocable OAuth credentials in the application service. Log draft, approved, sending, sent and uncertain outcomes. Prevent double clicks with a unique application operation ID. After an ambiguous send timeout, require reconciliation before retry. Record a portal handoff separately from confirmed submission. [Hopin application flow](https://www.hopinjobs.com/help) · [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes)

## Deployment, evaluation and rollout

Keep HTTP collection, optional rendering, parsing/indexing and API serving in independent process pools. Stream bounded batches to Postgres. Use object storage for permitted compressed payloads with expiry. Start with a Postgres task queue and outbox. Add Redis only when measured cache load justifies it. An initial load-test configuration is two 2-vCPU/4-GiB HTTP workers, one 4-vCPU/8-GiB parsing worker and a separate memory-limited renderer. These are trial sizes. Set renderer concurrency from measured peak RSS, memory budget and headroom. Autoscale on oldest due task and queue age within source quotas. More RAM cannot recover an unregistered employer or a missing query partition.

1. **Instrument and purge.** Build a stratified set of independently collected known openings and closed/excluded counterexamples. Include NCR and smaller cities, freshers and experienced roles, a health-tech developer and a clinical role at the same employer. Record baseline failures by stage. Shadow-classify existing inventory, inspect conflicts, then enable suppression and rollback by policy version.
2. **Fix retrieval and collection loss.** Replace the 500/600-row selection windows with indexed queries and test a relevant role beyond row 1,000. Persist source observations before advancing cursors. Replay a simulated mid-page crash. Roll out behind a read-path flag and compare query results.
3. **Broaden sources.** Start with verified ATS tenants, Telegram and one licensed search provider. Add campus and enterprise adapters by marginal coverage. Track every named portal individually, including blocked and zero-yield sources. Compare a week of shadow data before switching off overlapping collection.
4. **Publish and evaluate.** Test two simultaneous same-title requisitions, multi-location jobs, stale board mirrors, closed employer pages returning 200, an outage, zero model credentials and repeated digest dispatch. Track saturation separately for source quotas, network, CPU, memory and DB I/O.

Suggested release targets, to validate on measured traffic: at least 95% of eligible benchmark employer postings searchable within six hours, zero known hard-gate leaks in regression fixtures, less than 1% erroneous suppression in a labelled audit, and p95 search below 300 ms at measured peak traffic. Report numerator, denominator, sample size and per-source lag. Track false merges, stale apply links, share of uncovered employers, search recall@20, cost per unique eligible job and generative calls per 1,000 postings. Maintain a missing-job lookup by URL that reports the first failing stage: unknown source, uncollected partition, parse failure, policy exclusion, merge, expiry, indexing or ranking. This makes each user-reported miss actionable.
