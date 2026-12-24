import { useMemo, useState } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'

export type Facts = {
  skills?: string[]
  experienceText?: string | null
  compensation?: string | null
  summary?: string | null
}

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
  const [addingSkillKey, setAddingSkillKey] = useState('')
  const [optimisticKeys, setOptimisticKeys] = useState<string[]>([])

  const baseMatched = matchedSkillSet(candidateSkills, matchReason)
  const effectiveMatched = new Set([...baseMatched, ...optimisticKeys])
  const hasProfileSkills = effectiveMatched.size > 0
  const matchedCount = hasProfileSkills && skills?.length
    ? skills.filter(s => effectiveMatched.has(normalizeSkillKey(s))).length
    : 0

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

  return (
    <section className="stitch-facts" aria-label="Role details">
      {(experienceText || compensation) && (
        <div className="stitch-chip-row">
          {experienceText && <span className="stitch-meta-pill tabular-nums">{experienceText}</span>}
          {compensation && <span className="stitch-meta-pill tabular-nums">{compensation}</span>}
        </div>
      )}

      {summary && <p className="stitch-modal-summary">{summary}</p>}

      {!!orderedSkills?.length && (
        <div className="stitch-skill-match-section">
          <div className="spread">
            <span className="stitch-section-label">
              Skill match{hasProfileSkills ? ` · ${matchedCount}/${orderedSkills.length}` : ''}
            </span>
            {onAddSkill && matchedCount < orderedSkills.length && (
              <span className="stitch-muted-sm">Click unmatched skills to add to profile</span>
            )}
          </div>
          <div className="stitch-skill-grid">
            {orderedSkills.map((s, n) => {
              const sk = normalizeSkillKey(s)
              const matched = effectiveMatched.has(sk)
              const isAdding = addingSkillKey === sk
              if (matched) {
                return (
                  <div key={n} className="stitch-skill-grid-item is-matched">
                    <CheckCircle2 size={15} aria-hidden="true" />
                    <span>{s}</span>
                  </div>
                )
              }
              if (onAddSkill) {
                return (
                  <button
                    key={n}
                    type="button"
                    disabled={isAdding}
                    className="stitch-skill-grid-item is-addable"
                    title={`Add "${s}" to your profile`}
                    onClick={() => void handleAddSkill(s)}
                  >
                    <span>{s}</span>
                    <span className="stitch-skill-add-hint">
                      {isAdding ? <Loader2 size={13} className="spin" /> : '+ Add to profile'}
                    </span>
                  </button>
                )
              }
              return (
                <div key={n} className="stitch-skill-grid-item">
                  <span>{s}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </section>
  )
}

export function MatchDetails({ score, reason, decision }: { score: number, reason: string | null, decision?: 'eligible' | 'review' | 'excluded' }) {
  if (!reason) return null
  const scored = decision !== 'excluded' && decision !== 'review'
  return (
    <div className="stitch-subcard">
      <div className="spread">
        <span className="stitch-section-label">{scored ? 'Match breakdown' : decision === 'review' ? 'Needs review' : 'Outside preferences'}</span>
        {scored && <span className="stitch-match-pill tabular-nums">{score}% Match</span>}
      </div>
      {reason.split('\n').map((line, index) => <p className="stitch-muted-body" key={index}>{line}</p>)}
    </div>
  )
}
