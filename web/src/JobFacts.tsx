import { useId, useState } from 'react'
import { Check } from 'lucide-react'

export type Facts = {
  skills?: string[], experienceText?: string | null, compensation?: string | null, summary?: string | null
}
const tabs = ['Skills', 'Experience', 'CTC'] as const

const aliases: Record<string, string> = {
  reactjs: 'react',
  nodejs: 'node',
  nextjs: 'next',
  vuejs: 'vue',
  postgres: 'postgresql',
  js: 'javascript',
  ts: 'typescript',
  k8s: 'kubernetes',
  golang: 'go',
  tailwind: 'tailwindcss',
  'tailwind css': 'tailwindcss',
}

export function normalizeSkillKey(value: string) {
  const key = value.trim().toLowerCase().replace(/\.(?=js$)/, '')
  return aliases[key] ?? key
}

export function matchedSkillSet(candidateSkills?: string[], matchReason?: string | null) {
  const set = new Set((candidateSkills || []).map(normalizeSkillKey).filter(Boolean))
  const matchedLine = matchReason?.match(/Matched \d+\/\d+:\s*([^\n.]+(?:\.js)?)/i)?.[1]
  if (matchedLine && matchedLine.toLowerCase() !== 'none') {
    for (const item of matchedLine.split(',')) {
      const cleaned = item.replace(/\.$/, '').trim()
      if (cleaned) set.add(normalizeSkillKey(cleaned))
    }
  }
  return set
}

export function JobFacts({
  skills,
  experienceText,
  compensation,
  summary,
  candidateSkills,
  matchReason,
}: Facts & { candidateSkills?: string[], matchReason?: string | null }) {
  const [active, setActive] = useState(0)
  const id = useId()
  const matchedSet = matchedSkillSet(candidateSkills, matchReason)
  const hasProfileSkills = matchedSet.size > 0
  const matchedCount = hasProfileSkills && skills?.length
    ? skills.filter(s => matchedSet.has(normalizeSkillKey(s))).length
    : 0
  const orderedSkills = hasProfileSkills && skills?.length
    ? [...skills].sort((a, b) => Number(matchedSet.has(normalizeSkillKey(b))) - Number(matchedSet.has(normalizeSkillKey(a))))
    : skills

  return <section className="job-facts" aria-label="Job description">
    <div role="tablist" aria-label="Job requirements" onKeyDown={event => {
      const next = { ArrowRight: (active + 1) % 3, ArrowLeft: (active + 2) % 3, Home: 0, End: 2 }[event.key]
      if (next === undefined) return
      event.preventDefault()
      setActive(next)
      event.currentTarget.querySelectorAll('button')[next].focus()
    }}>
      {tabs.map((tab, i) => <button key={tab} role="tab" id={id + '-tab-' + i} aria-selected={active === i}
        aria-controls={id + '-panel-' + i} tabIndex={active === i ? 0 : -1} onClick={() => setActive(i)}>{tab}</button>)}
    </div>
    {tabs.map((tab, i) => <div key={tab} role="tabpanel" hidden={active !== i} tabIndex={0} id={id + '-panel-' + i} aria-labelledby={id + '-tab-' + i}>
      {i === 0 ? orderedSkills?.length ? <>
        {hasProfileSkills && <p className="skill-legend">{matchedCount} of {orderedSkills.length} listed skills match your profile</p>}
        <ul className="skill-list">
          {orderedSkills.map((s, n) => {
            const matched = hasProfileSkills && matchedSet.has(normalizeSkillKey(s))
            return <li key={n} className={hasProfileSkills ? (matched ? 'skill-matched' : 'skill-unmatched') : undefined}>
              {matched && <Check size={13} aria-hidden="true"/>}{s}
            </li>
          })}
        </ul>
      </> : 'Skills not specified.'
        : i === 1 ? experienceText || 'Experience not specified.' : compensation || 'Compensation not disclosed.'}
    </div>)}
    <h3>Job summary</h3><p>{summary || 'The source did not provide a description.'}</p>
  </section>
}

export function MatchDetails({ score, reason }: { score: number, reason: string | null }) {
  return <section className="match" aria-label="Match explanation"><strong>{score}% match</strong>
    {reason ? <ul>{reason.split('\n').map((line,i) => <li key={i}>{line}</li>)}</ul> : <p>Match details are unavailable for this score.</p>}
  </section>
}
