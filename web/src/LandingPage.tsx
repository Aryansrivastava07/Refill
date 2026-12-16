import { useRef } from 'react'
import { motion, useReducedMotion, useScroll, useSpring, useTransform } from 'motion/react'
import { ArrowRight, Check, Instagram, Layers3, PanelTop, Send, SlidersHorizontal, Sparkles, Sunrise } from 'lucide-react'
import { jobs as baseDemoJobs, type Job } from './demo'

type Session = 'unknown' | 'guest' | 'member'

const revealEase = [0.22, 1, 0.36, 1] as const

function PreviewMonogram({ job }: { job: Job }) {
  return <span aria-hidden="true" className={'company c-' + job.id}>{job.company.slice(0, 1)}</span>
}

export function LandingPage({ session }: { session: Session }) {
  const reduced = useReducedMotion()
  const heroRef = useRef<HTMLElement>(null)
  const flowRef = useRef<HTMLElement>(null)

  const { scrollYProgress: heroScroll } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start'],
  })
  const smoothHero = useSpring(heroScroll, { stiffness: 120, damping: 24, mass: 0.3 })

  const heroCopyY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, 36])
  const backCardY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, -28])
  const frontCardY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, -68])
  const floatPillY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, -96])
  const gridOpacity = useTransform(smoothHero, [0, 0.9], [1, 0.35])

  const { scrollYProgress: flowScroll } = useScroll({
    target: flowRef,
    offset: ['start end', 'end start'],
  })
  const smoothFlow = useSpring(flowScroll, { stiffness: 110, damping: 26, mass: 0.3 })
  const colOneY = useTransform(smoothFlow, [0, 1], reduced ? [0, 0] : [22, -16])
  const colTwoY = useTransform(smoothFlow, [0, 1], reduced ? [0, 0] : [42, -24])
  const colThreeY = useTransform(smoothFlow, [0, 1], reduced ? [0, 0] : [60, -32])
  const colOffsets = [colOneY, colTwoY, colThreeY]

  const featured = baseDemoJobs[0]
  const queuedPreview = baseDemoJobs.slice(1, 4)

  return (
    <main className="landing-modern">
      <section className="hero-modern" ref={heroRef}>
        <motion.div className="hero-backdrop" style={{ opacity: gridOpacity }} aria-hidden="true" />

        <motion.div
          className="hero-copy"
          style={{ y: heroCopyY }}
          initial={reduced ? false : { opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: revealEase }}
        >
          <div className="hero-pill">
            <Sunrise size={15} />
            <span>Morning application workspace</span>
          </div>
          <h1>
            Save the lead.
            <br />
            <span>Make your move.</span>
          </h1>
          <p className="hero-lead">
            Turn saved hiring Reels, Telegram posts, and curated ATS boards into one calm morning swipe queue — with AI-tailored emails, CVs, and referral contacts ready in seconds.
          </p>
          <div className="actions hero-actions">
            <a className="button primary pill-btn" href="#queue">
              <PanelTop size={17} />
              <span>Try Interactive Demo</span>
            </a>
            <a className="button pill-btn" href="#account/queue">
              <span>{session === 'member' ? 'Open Dashboard' : session === 'guest' ? 'Sign In' : 'Open Workspace'}</span>
              <ArrowRight size={16} />
            </a>
          </div>
          <small className="hero-hint">No sign-up or API key required to try the demo queue.</small>
        </motion.div>

        <div className="hero-stage" aria-label="Interactive swipe queue preview">
          <motion.div className="stage-card stage-back" style={{ y: backCardY }}>
            <div className="spread">
              <span className="stage-eyebrow">Up next · 09:00 IST</span>
              <span className="badge">{baseDemoJobs.length} queued</span>
            </div>
            <div className="stage-mini-list">
              {queuedPreview.map((job) => (
                <div className="stage-mini-row" key={job.id}>
                  <PreviewMonogram job={job} />
                  <div>
                    <strong>{job.role}</strong>
                    <small>{job.company} · {job.source}</small>
                  </div>
                  <b>{job.score}%</b>
                </div>
              ))}
            </div>
          </motion.div>

          <motion.article
            className="stage-card stage-front"
            style={{ y: frontCardY }}
            initial={reduced ? false : { opacity: 0, y: 24, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.55, delay: 0.08, ease: revealEase }}
            whileHover={reduced ? undefined : { y: -4, rotate: -0.5 }}
          >
            <div className="spread">
              <span className="stage-eyebrow">{featured.source}</span>
              <span className="badge badge-score">{featured.score}% match</span>
            </div>
            <div className="stage-role">
              <PreviewMonogram job={featured} />
              <div>
                <h2>{featured.role}</h2>
                <p>{featured.company} · {featured.location}</p>
              </div>
            </div>
            <ul className="skill-list compact-skills">
              {featured.skills.slice(0, 4).map((sk) => (
                <li key={sk} className="skill-matched">
                  <Check size={12} aria-hidden="true" />
                  {sk}
                </li>
              ))}
            </ul>
            <p className="stage-summary">
              {featured.excerpt || `${featured.company} is hiring a ${featured.role} in ${featured.location}.`}
            </p>
            <div className="stage-swipe-bar">
              <span className="stage-chip-ghost">← Skip</span>
              <a className="button primary btn-compact pill-btn" href="#queue">
                Auto apply →
              </a>
            </div>
          </motion.article>

          <motion.div
            className="stage-float-chip"
            style={{ y: floatPillY }}
            initial={reduced ? false : { opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5, delay: 0.22, ease: revealEase }}
          >
            <Sparkles size={14} />
            <span>AI mail + CV ready</span>
          </motion.div>
        </div>
      </section>

      <section className="workflow-section" ref={flowRef} aria-label="How Refill works">
        <motion.div
          className="section-head"
          initial={reduced ? false : { opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 0.35 }}
          transition={{ duration: 0.45, ease: revealEase }}
        >
          <span className="hero-pill"><Layers3 size={14} /> Simple by design</span>
          <h2>One calm flow from discovery to application.</h2>
          <p>Built around the swipe queue so you spend your morning acting on high-fit roles instead of digging through spreadsheets.</p>
        </motion.div>

        <div className="workflow-grid">
          {[
            {
              step: '01',
              icon: Instagram,
              title: 'Capture posts & boards',
              text: 'Forward Reels, Telegram posts, or browse curated Greenhouse, Lever, Ashby, and Unstop listings in one place.',
            },
            {
              step: '02',
              icon: SlidersHorizontal,
              title: 'Swipe high-fit matches',
              text: 'Review skill overlap, experience fit, and compensation clearly. Swipe right on what matters, left on noise.',
            },
            {
              step: '03',
              icon: Send,
              title: 'Apply with tailored outreach',
              text: 'Generate Gemini or Groq cold emails, tailor ATS-safe CVs, and find LinkedIn referral contacts right inside Details.',
            },
          ].map(({ step, icon: Icon, title, text }, idx) => (
            <motion.article
              key={title}
              className="workflow-card"
              style={{ y: colOffsets[idx] }}
              initial={reduced ? false : { opacity: 0, y: 20 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, amount: 0.2 }}
              transition={{ duration: 0.45, delay: idx * 0.08, ease: revealEase }}
            >
              <div className="spread">
                <span className="workflow-icon"><Icon size={18} /></span>
                <span className="workflow-step">{step}</span>
              </div>
              <h3>{title}</h3>
              <p>{text}</p>
            </motion.article>
          ))}
        </div>
      </section>

      <motion.section
        className="cta-band"
        initial={reduced ? false : { opacity: 0, y: 18 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ duration: 0.45, ease: revealEase }}
      >
        <div>
          <h2>Ready for a faster morning queue?</h2>
          <p>Explore live open roles or jump straight into the swipe demo.</p>
        </div>
        <div className="actions">
          <a className="button pill-btn" href="#discover">Browse open roles</a>
          <a className="button primary pill-btn" href="#account/queue">Open workspace <ArrowRight size={16} /></a>
        </div>
      </motion.section>
    </main>
  )
}
