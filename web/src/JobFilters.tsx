import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronDown, Search, SlidersHorizontal, X } from 'lucide-react'
import { normalizeSkillKey } from './JobFacts'

export type FilterableJob = {
  createdAt?: string
  role: string
  normalizedRole?: string | null
  company: string
  attribution?: string | null
  sourceType: string
  workMode?: string
  experienceLevel?: string
  experienceText?: string | null
  minYearsExp?: number | null
  maxYearsExp?: number | null
  compensation?: string | null
  salaryMinLpa?: number | null
  salaryMaxLpa?: number | null
  skills?: string[]
  status?: string
}

export type JobFilterState = {
  hours: number
  addedFrom: string
  addedThrough: string
  role: string
  years: number
  experience: string
  ctc: string
  skills: string[]
  workMode: string
  source: string
  status: string
}

export const emptyJobFilters: JobFilterState = {
  hours: 0,
  addedFrom: '',
  addedThrough: '',
  role: '',
  years: -1,
  experience: '',
  ctc: '',
  skills: [],
  workMode: '',
  source: '',
  status: '',
}

const experienceOptions = [
  { value: 'INTERN', label: 'Intern (0 yrs)' },
  { value: 'FRESHER', label: 'Fresher (0–1 yrs)' },
  { value: 'JUNIOR', label: 'Junior (1–3 yrs)' },
  { value: 'MID', label: 'Mid-level (3–6 yrs)' },
  { value: 'SENIOR', label: 'Senior (6–10 yrs)' },
  { value: 'STAFF', label: 'Staff+ (10+ yrs)' },
] as const

const experienceBounds: Record<string, [number, number]> = {
  INTERN: [0, 0.5],
  FRESHER: [0, 1.5],
  JUNIOR: [1, 3],
  MID: [3, 6],
  SENIOR: [6, 10],
  STAFF: [10, 50],
}

const ctcOptions = [
  { value: 'disclosed', label: 'Disclosed only' },
  { value: '6', label: '6+ LPA' },
  { value: '10', label: '10+ LPA' },
  { value: '15', label: '15+ LPA' },
  { value: '25', label: '25+ LPA' },
] as const

function formatLabel(value: string) {
  return value.replaceAll('_', ' ').toLowerCase().replace(/^\w/, ch => ch.toUpperCase())
}

function sourceLabel(job: FilterableJob) {
  return job.attribution || formatLabel(job.sourceType)
}

export function extractSalaryLpa(job: Pick<FilterableJob, 'compensation' | 'salaryMinLpa' | 'salaryMaxLpa'>): { min: number; max: number } | null {
  if (typeof job.salaryMinLpa === 'number' || typeof job.salaryMaxLpa === 'number') {
    const lo = typeof job.salaryMinLpa === 'number' ? job.salaryMinLpa : (job.salaryMaxLpa as number)
    const hi = typeof job.salaryMaxLpa === 'number' ? job.salaryMaxLpa : lo
    return { min: Math.min(lo, hi), max: Math.max(lo, hi) }
  }
  const raw = (job.compensation || '').trim()
  if (!raw) return null

  const lpaMatches = [...raw.matchAll(/(\d+(?:\.\d+)?)\s*(?:[-–—to]+\s*(\d+(?:\.\d+)?)\s*)?(?:lpa|lacs?\s*p\.?a\.?|lakhs?)/gi)]
  if (lpaMatches.length) {
    const nums = lpaMatches.flatMap(m => [Number(m[1]), m[2] ? Number(m[2]) : Number(m[1])]).filter(n => Number.isFinite(n) && n > 0)
    if (nums.length) return { min: Math.min(...nums), max: Math.max(...nums) }
  }

  const isForeign = /\$|\b(?:USD|EUR|GBP|CAD|AUD|SGD)\b/i.test(raw)
  const isMonthly = /\/\s*(?:mo|month)\b|\b(?:per\s*month|monthly|p\.?m\.?)\b/i.test(raw)
  const scaled: number[] = []
  for (const m of raw.matchAll(/(\d+(?:,\d{2,3})*(?:\.\d+)?)\s*([kKmM])?/g)) {
    const base = Number(m[1].replace(/,/g, ''))
    if (!Number.isFinite(base) || base <= 0) continue
    const suffix = (m[2] || '').toLowerCase()
    const rawNum = suffix === 'k' ? base * 1000 : suffix === 'm' ? base * 1_000_000 : base
    if (isForeign) {
      const annual = isMonthly ? rawNum * 12 : rawNum
      scaled.push((annual * 83) / 100_000)
    } else if (isMonthly && rawNum >= 3000) {
      scaled.push((rawNum * 12) / 100_000)
    } else if (rawNum >= 100_000) {
      scaled.push(rawNum / 100_000)
    }
  }
  if (!scaled.length) return null
  return { min: Math.min(...scaled), max: Math.max(...scaled) }
}

function parseExperienceYears(job: Pick<FilterableJob, 'minYearsExp' | 'maxYearsExp' | 'experienceText' | 'role'>): [number, number] | null {
  if (typeof job.minYearsExp === 'number' || typeof job.maxYearsExp === 'number') {
    const lo = typeof job.minYearsExp === 'number' ? job.minYearsExp : 0
    const hi = typeof job.maxYearsExp === 'number' ? job.maxYearsExp : Infinity
    return [lo, Math.max(lo, hi)]
  }
  const text = `${job.experienceText || ''} ${job.role || ''}`
  const range = text.match(/(\d+(?:\.\d+)?)\s*[-–—to]+\s*(\d+(?:\.\d+)?)\s*\+?\s*(?:yrs?|years?)/i)
  if (range) return [Number(range[1]), Number(range[2])]
  const plus = text.match(/(\d+(?:\.\d+)?)\s*\+\s*(?:yrs?|years?)/i)
  if (plus) {
    const lo = Number(plus[1])
    return [lo, Infinity]
  }
  const single = text.match(/\b(\d+(?:\.\d+)?)\s*(?:yrs?|years?)\b/i)
  if (single) {
    const v = Number(single[1])
    return [v, v]
  }
  return null
}

export function ExperienceSlider({ years, change }: { years: number, change: (value: number) => void }) {
  const label = years < 0 ? 'Any' : years === 0 ? 'Fresher' : years === 20 ? '20+ years' : years + (years === 1 ? ' year' : ' years')
  return <label className="experience-slider">
    <span>Experience <strong>{label}</strong></span>
    <input type="range" min={-1} max={20} step={1} value={years} aria-label="Years of experience"
      aria-valuetext={label} onChange={event => change(event.currentTarget.valueAsNumber)} />
  </label>
}

export function matchesJobFilters(job: FilterableJob, filters: JobFilterState, now = Date.now()): boolean {
  if (filters.hours) {
    const age = now - Date.parse(job.createdAt || '')
    if (!Number.isFinite(age) || age < 0 || age > filters.hours * 3600000) return false
  }
  if (filters.addedFrom || filters.addedThrough) {
    const added = Date.parse(job.createdAt || '')
    if (!Number.isFinite(added)) return false
    if (filters.addedFrom && added < Date.parse(filters.addedFrom + '+05:30')) return false
    // The end minute includes captures up to its final millisecond.
    if (filters.addedThrough && added >= Date.parse(filters.addedThrough + '+05:30') + 60_000) return false
  }
  if (filters.role.trim()) {
    const q = filters.role.trim().toLowerCase()
    const roleText = `${job.role} ${job.normalizedRole || ''} ${job.company}`.toLowerCase()
    if (!roleText.includes(q)) return false
  }

  if (filters.years >= 0) {
    const range = parseExperienceYears(job) ?? experienceBounds[job.experienceLevel?.toUpperCase() || '']
    if (!range || range[1] < filters.years || (filters.years < 20 && range[0] > filters.years)) return false
  }

  if (filters.experience) {
    const level = (job.experienceLevel || 'UNKNOWN').toUpperCase()
    if (level !== 'UNKNOWN') {
      if (level !== filters.experience) return false
    } else {
      const target = experienceBounds[filters.experience]
      const yrs = parseExperienceYears(job)
      if (!target || !yrs) return false
      const [tLo, tHi] = target
      const [jLo, jHi] = yrs
      if (jHi < tLo || jLo > tHi) return false
    }
  }

  if (filters.ctc) {
    const range = extractSalaryLpa(job)
    if (filters.ctc === 'disclosed') {
      if (!job.compensation?.trim() && !range) return false
    } else {
      const threshold = Number(filters.ctc)
      if (!range || range.max < threshold) return false
    }
  }

  if (filters.skills.length > 0) {
    const jobKeys = new Set((job.skills || []).map(normalizeSkillKey).filter(Boolean))
    for (const wanted of filters.skills) {
      if (!jobKeys.has(normalizeSkillKey(wanted))) return false
    }
  }

  if (filters.workMode) {
    if ((job.workMode || 'UNKNOWN').toUpperCase() !== filters.workMode) return false
  }

  if (filters.source) {
    if (sourceLabel(job) !== filters.source) return false
  }

  if (filters.status) {
    if ((job.status || '') !== filters.status) return false
  }

  return true
}

export function countActiveFilters(filters: JobFilterState): number {
  return (
    (filters.hours ? 1 : 0) +
    (filters.role.trim() ? 1 : 0) +
    (filters.years >= 0 ? 1 : 0) +
    (filters.experience ? 1 : 0) +
    (filters.addedFrom || filters.addedThrough ? 1 : 0) +
    (filters.ctc ? 1 : 0) +
    (filters.skills.length > 0 ? 1 : 0) +
    (filters.workMode ? 1 : 0) +
    (filters.source ? 1 : 0) +
    (filters.status ? 1 : 0)
  )
}

export function JobFiltersBar({
  items,
  filters,
  onChange,
  showStatus = false,
  totalFiltered,
}: {
  items: FilterableJob[]
  filters: JobFilterState
  onChange: (next: JobFilterState) => void
  showStatus?: boolean
  totalFiltered?: number
}) {
  const roleListId = useId()
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [skillQuery, setSkillQuery] = useState('')
  const popRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!skillsOpen && !moreOpen) return
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node
      if (skillsOpen && popRef.current && !popRef.current.contains(target)) {
        setSkillsOpen(false)
      }
      if (moreOpen && moreRef.current && !moreRef.current.contains(target)) {
        setMoreOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSkillsOpen(false)
        setMoreOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [skillsOpen, moreOpen])

  const roleSuggestions = useMemo(() => {
    const names = new Set<string>()
    for (const item of items) {
      const n = (item.normalizedRole || item.role || '').trim()
      if (n) names.add(n)
    }
    return [...names].sort((a, b) => a.localeCompare(b)).slice(0, 60)
  }, [items])

  const skillOptions = useMemo(() => {
    const byKey = new Map<string, { label: string; count: number }>()
    for (const item of items) {
      const seenInJob = new Set<string>()
      for (const raw of item.skills || []) {
        const clean = raw.trim()
        const key = normalizeSkillKey(clean)
        if (!key || seenInJob.has(key)) continue
        seenInJob.add(key)
        const prev = byKey.get(key)
        if (prev) {
          prev.count += 1
        } else {
          byKey.set(key, { label: clean, count: 1 })
        }
      }
    }
    const selectedSet = new Set(filters.skills.map(normalizeSkillKey))
    return [...byKey.entries()]
      .map(([key, v]) => ({ key, label: v.label, count: v.count, checked: selectedSet.has(key) }))
      .sort((a, b) => Number(b.checked) - Number(a.checked) || b.count - a.count || a.label.localeCompare(b.label))
  }, [items, filters.skills])

  const visibleSkillOptions = useMemo(() => {
    const q = skillQuery.trim().toLowerCase()
    if (!q) return skillOptions
    return skillOptions.filter(o => o.label.toLowerCase().includes(q) || o.key.includes(q))
  }, [skillOptions, skillQuery])

  const sourceOptions = useMemo(
    () => [...new Set(items.map(sourceLabel).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [items],
  )

  const workModeOptions = useMemo(
    () => [...new Set(items.map(i => (i.workMode || 'UNKNOWN').toUpperCase()).filter(Boolean))],
    [items],
  )

  const statusOptions = useMemo(
    () => [...new Set(items.map(i => i.status || '').filter(Boolean))],
    [items],
  )

  const activeCount = countActiveFilters(filters)
  const secondaryCount =
    (filters.addedFrom || filters.addedThrough ? 1 : 0) +
    (filters.ctc ? 1 : 0) +
    (filters.workMode ? 1 : 0) +
    (filters.source ? 1 : 0) +
    (filters.status ? 1 : 0)

  function toggleSkill(label: string) {
    const targetKey = normalizeSkillKey(label)
    const exists = filters.skills.some(s => normalizeSkillKey(s) === targetKey)
    const nextSkills = exists
      ? filters.skills.filter(s => normalizeSkillKey(s) !== targetKey)
      : [...filters.skills, label]
    onChange({ ...filters, skills: nextSkills })
  }

  return <section className="stitch-filters-wrap" aria-label="Filter jobs">
    <div className="stitch-filter-bar">
      <label className="stitch-filter-search">
        <Search size={15} aria-hidden="true" className="stitch-filter-search-icon" />
        <input
          type="search"
          aria-label="Search role or company"
          list={roleListId}
          value={filters.role}
          onChange={e => onChange({ ...filters, role: e.target.value })}
          placeholder="Search role or company…"
        />
        <datalist id={roleListId}>
          {roleSuggestions.map(r => <option key={r} value={r} />)}
        </datalist>
      </label>

      <div className="stitch-filter-actions">
        <select aria-label="Added within" className="stitch-filter-btn" value={filters.hours}
          onChange={e => onChange({ ...filters, hours: Number(e.target.value) })}>
          <option value={0}>Any time</option>
          {[1, 3, 6, 24, 168].map(h => <option key={h} value={h}>{h === 168 ? 'Last 7 days' : h === 1 ? 'Last hour' : 'Last ' + h + ' hours'}</option>)}
        </select>
        <ExperienceSlider years={filters.years} change={years => onChange({ ...filters, years })} />
        <label className="stitch-filter-select-wrap">
          <span className="sr-only">Experience</span>
          <select
            aria-label="Experience level"
            value={filters.experience}
            onChange={e => onChange({ ...filters, experience: e.target.value })}
          >
            <option value="">All levels</option>
            {experienceOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
          </select>
        </label>

        <div className="stitch-popover-anchor" ref={popRef}>
          <button
            type="button"
            className={'stitch-filter-btn' + (filters.skills.length ? ' is-active' : '')}
            aria-expanded={skillsOpen}
            aria-haspopup="true"
            onClick={() => { setSkillsOpen(o => !o); setMoreOpen(false) }}
          >
            <span>Skills{filters.skills.length ? ` (${filters.skills.length})` : ''}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {skillsOpen && (
            <div className="skills-popover" role="group" aria-label="Filter by skills">
              <div className="skills-popover-head">
                <label className="skills-search">
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    value={skillQuery}
                    onChange={e => setSkillQuery(e.target.value)}
                    placeholder="Filter skills…"
                    autoFocus
                  />
                </label>
                {filters.skills.length > 0 && (
                  <button type="button" className="btn-compact" onClick={() => onChange({ ...filters, skills: [] })}>Clear</button>
                )}
              </div>
              <div className="skills-checkbox-list">
                {visibleSkillOptions.length > 0 ? visibleSkillOptions.map(opt => (
                  <label key={opt.key} className="skill-check-item">
                    <input
                      type="checkbox"
                      checked={opt.checked}
                      onChange={() => toggleSkill(opt.label)}
                    />
                    <span className="skill-check-text">{opt.label}</span>
                    <small>{opt.count}</small>
                  </label>
                )) : <p className="muted">No skills match “{skillQuery}”.</p>}
              </div>
            </div>
          )}
        </div>

        <div className="stitch-popover-anchor" ref={moreRef}>
          <button
            type="button"
            className={'stitch-filter-btn' + (moreOpen || secondaryCount > 0 ? ' is-active' : '')}
            aria-expanded={moreOpen}
            aria-haspopup="true"
            onClick={() => { setMoreOpen(v => !v); setSkillsOpen(false) }}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            <span>{secondaryCount > 0 ? `Filters (${secondaryCount})` : 'Filters'}</span>
          </button>
          <AnimatePresence initial={false}>
            {moreOpen && (
              <motion.div
                className="stitch-filters-popover"
                role="group"
                aria-label="More filters"
                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.98 }}
                transition={{ duration: 0.16, ease: [0.2, 0, 0, 1] }}
              >
                <div className="stitch-filters-popover-grid">
                  <label>
                    <span>Added from (IST)</span>
                    <input type="datetime-local" value={filters.addedFrom} max={filters.addedThrough || undefined}
                      onChange={e => onChange({ ...filters, addedFrom: e.target.value })} />
                  </label>
                  <label>
                    <span>Added through (IST)</span>
                    <input type="datetime-local" value={filters.addedThrough} min={filters.addedFrom || undefined}
                      onChange={e => onChange({ ...filters, addedThrough: e.target.value })} />
                  </label>
                  {filters.addedThrough && filters.addedFrom > filters.addedThrough &&
                    <small role="alert">Choose an end time at or after the start.</small>}
                  <label>
                    <span>CTC / Salary</span>
                    <select value={filters.ctc} onChange={e => onChange({ ...filters, ctc: e.target.value })}>
                      <option value="">Any CTC</option>
                      {ctcOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                    </select>
                  </label>

                  <label>
                    <span>Work mode</span>
                    <select value={filters.workMode} onChange={e => onChange({ ...filters, workMode: e.target.value })}>
                      <option value="">All modes</option>
                      {workModeOptions.map(m => <option key={m} value={m}>{formatLabel(m)}</option>)}
                    </select>
                  </label>

                  <label>
                    <span>Source</span>
                    <select value={filters.source} onChange={e => onChange({ ...filters, source: e.target.value })}>
                      <option value="">All sources</option>
                      {sourceOptions.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </label>

                  {showStatus && statusOptions.length > 0 && (
                    <label>
                      <span>Status</span>
                      <select value={filters.status} onChange={e => onChange({ ...filters, status: e.target.value })}>
                        <option value="">All statuses</option>
                        {statusOptions.map(s => <option key={s} value={s}>{formatLabel(s)}</option>)}
                      </select>
                    </label>
                  )}
                </div>
                <div className="stitch-filters-popover-foot">
                  <button
                    type="button"
                    className="btn-compact"
                    onClick={() => {
                      onChange(emptyJobFilters)
                      setSkillQuery('')
                      setMoreOpen(false)
                    }}
                  >
                    Reset all
                  </button>
                  <button type="button" className="btn-compact primary" onClick={() => setMoreOpen(false)}>
                    Done
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {activeCount > 0 && (
          <button
            type="button"
            className="stitch-filter-reset"
            onClick={() => { onChange(emptyJobFilters); setSkillQuery('') }}
          >
            Reset ({activeCount})
          </button>
        )}
      </div>
    </div>

    {(filters.skills.length > 0 || activeCount > 0) && (
      <div className="filter-meta-row">
        {filters.skills.length > 0 && (
          <div className="active-filter-chips">
            {filters.skills.map(sk => (
              <button key={sk} type="button" className="active-skill-chip" onClick={() => toggleSkill(sk)} title={`Remove ${sk}`}>
                <Check size={12} aria-hidden="true" />{sk}<X size={12} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        {typeof totalFiltered === 'number' && (
          <span className="muted">Showing {totalFiltered} of {items.length}</span>
        )}
      </div>
    )}
  </section>
}
