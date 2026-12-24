import { useId, useMemo, useState } from 'react'
import { Check, Loader2, Plus } from 'lucide-react'

export type Facts = {
  skills?: string[]
  experienceText?: string | null
  compensation?: string | null
  summary?: string | null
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
  onAddSkill,
}: Facts & {
  candidateSkills?: string[]
  matchReason?: string | null
  onAddSkill?: (skill: string) => Promise<void> | void
}) {
  const [active, setActive] = useState(0)
  const [addingSkillKey, setAddingSkillKey] = useState('')
  const [optimisticKeys, setOptimisticKeys] = useState<string[]>([])
  const id = useId()

  const baseMatched = matchedSkillSet(candidateSkills, matchReason)
  const effectiveMatched = new Set([...baseMatched, ...optimisticKeys])
  const hasProfileSkills = effectiveMatched.size > 0
  const matchedCount = hasProfileSkills && skills?.length
    ? skills.filter(s => effectiveMatched.has(normalizeSkillKey(s))).length
    : 0

  // Keep matched skills ordered first per listing without jumping pills mid-click.
  const skillsSignature = (skills || []).join('\u0001')
  const orderedSkills = useMemo(() => {
    if (!skills?.length) return skills
    if (!baseMatched.size) return skills
    return [...skills].sort((a, b) => Number(baseMatched.has(normalizeSkillKey(b))) - Number(baseMatched.has(normalizeSkillKey(a))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [skillsSignature])

  async function handleAddSkill(skill: string) {
    if (!onAddSkill) return
    const k = normalizeSkillKey(skill)
    if (!k || effectiveMatched.has(k) || addingSkillKey) return
    setAddingSkillKey(k)
    setOptimisticKeys(prev => (prev.includes(k) ? prev : [...prev, k]))
    try {
      await onAddSkill(skill)
    } catch {
      setOptimisticKeys(prev => prev.filter(item => item !== k))
    } finally {
      setAddingSkillKey('')
    }
  }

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
        {(hasProfileSkills || onAddSkill) && (
          <p className="skill-legend">
            {hasProfileSkills ? `${matchedCount} of ${orderedSkills.length} listed skills match your profile` : `${orderedSkills.length} listed skills`}
            {onAddSkill && matchedCount < orderedSkills.length && <span className="skill-legend-hint"> · Click a skill to add to profile</span>}
          </p>
        )}
        <ul className="skill-list">
          {orderedSkills.map((s, n) => {
            const sk = normalizeSkillKey(s)
            const matched = effectiveMatched.has(sk)
            const isAdding = addingSkillKey === sk
            if (matched) {
              return <li key={n} className="skill-matched">
                <Check size={13} aria-hidden="true"/>{s}
              </li>
            }
            if (onAddSkill) {
              return <li key={n} className="skill-unmatched skill-interactive">
                <button
                  type="button"
                  className="skill-add-btn"
                  disabled={!!addingSkillKey}
                  aria-label={`Add ${s} to your profile skills`}
                  title="Click to add skill to your profile"
                  onClick={() => void handleAddSkill(s)}
                >
                  {isAdding ? <Loader2 size={13} className="spin" aria-hidden="true"/> : <Plus size={13} aria-hidden="true"/>}
                  <span>{s}</span>
                </button>
              </li>
            }
            return <li key={n} className={hasProfileSkills ? 'skill-unmatched' : undefined}>{s}</li>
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
