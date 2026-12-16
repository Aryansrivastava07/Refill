import { useRef } from 'react'
import { motion, useReducedMotion, useScroll, useSpring, useTransform } from 'motion/react'
import { BookmarkPlus, CheckCircle2, Layers, Send } from 'lucide-react'

type Session = 'unknown' | 'guest' | 'member'

const enterEase = [0.2, 0, 0, 1] as const

export function LandingPage({ session }: { session: Session }) {
  const reduced = useReducedMotion()
  const heroRef = useRef<HTMLElement>(null)
  const workflowRef = useRef<HTMLElement>(null)

  const { scrollYProgress: heroProgress } = useScroll({
    target: heroRef,
    offset: ['start start', 'end start'],
  })
  const smoothHero = useSpring(heroProgress, { stiffness: 130, damping: 24, mass: 0.25 })

  const copyY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, 28])
  const backStackY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, -18])
  const midStackY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, -34])
  const frontCardY = useTransform(smoothHero, [0, 1], reduced ? [0, 0] : [0, -56])

  const { scrollYProgress: flowProgress } = useScroll({
    target: workflowRef,
    offset: ['start end', 'end start'],
  })
  const smoothFlow = useSpring(flowProgress, { stiffness: 120, damping: 26, mass: 0.25 })
  const step0Y = useTransform(smoothFlow, [0, 1], reduced ? [0, 0] : [18, -10])
  const step1Y = useTransform(smoothFlow, [0, 1], reduced ? [0, 0] : [34, -18])
  const step2Y = useTransform(smoothFlow, [0, 1], reduced ? [0, 0] : [50, -24])
  const stepOffsets = [step0Y, step1Y, step2Y]

  const primaryHref = '#account/queue'
  const primaryLabel = session === 'member' ? 'Open Workspace' : session === 'guest' ? 'Sign In' : 'Open Workspace'

  return (
    <main id="top" className="stitch-landing">
      {/* Hero Split */}
      <section className="stitch-hero" ref={heroRef}>
        <motion.div
          className="stitch-hero-copy"
          style={{ y: copyY }}
          initial={reduced ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: enterEase }}
        >
          <div className="stitch-hero-text">
            <h1 className="stitch-display">Save the lead. Make your move.</h1>
            <p className="stitch-lead-text">
              Turn saved Instagram Reels, Telegram posts, and curated job boards into a calm morning swipe queue and apply with AI-written emails and CVs.
            </p>
          </div>
          <div className="stitch-hero-actions">
            <a href={primaryHref} className="stitch-btn-primary pill-btn stitch-btn-lg">
              {primaryLabel}
            </a>
            <a href="#queue" className="stitch-btn-outline pill-btn stitch-btn-lg">
              Try Demo
            </a>
          </div>
        </motion.div>

        {/* Floating Layered Swipe Card Stack */}
        <div id="preview" className="stitch-hero-stage" aria-label="Swipe queue preview">
          <div className="stitch-stack-wrap">
            <motion.div aria-hidden="true" className="stitch-stack-layer stitch-stack-back" style={{ y: backStackY }} />
            <motion.div aria-hidden="true" className="stitch-stack-layer stitch-stack-mid" style={{ y: midStackY }} />

            <motion.article
              className="stitch-hero-card"
              style={{ y: frontCardY }}
              initial={reduced ? false : { opacity: 0, y: 20, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.4, delay: 0.06, ease: enterEase }}
              whileHover={reduced ? undefined : { y: -4 }}
            >
              <header className="stitch-card-head">
                <div className="stitch-card-title-wrap">
                  <div className="stitch-monogram stitch-monogram-lg">P</div>
                  <div>
                    <h2>Staff Software Engineer</h2>
                    <p>Perplexity · San Francisco · Hybrid</p>
                  </div>
                </div>
                <span className="stitch-match-pill">92% Match</span>
              </header>

              <div className="stitch-card-body">
                <p className="stitch-card-summary">
                  Architect low-latency distributed search infrastructure powering real-time citation answers across millions of daily queries.
                </p>

                <div className="stitch-chip-row">
                  <span className="stitch-skill-chip is-matched"><CheckCircle2 size={14} aria-hidden="true" />Distributed Systems</span>
                  <span className="stitch-skill-chip is-matched"><CheckCircle2 size={14} aria-hidden="true" />Rust</span>
                  <span className="stitch-skill-chip is-matched"><CheckCircle2 size={14} aria-hidden="true" />Search Infra</span>
                  <span className="stitch-skill-chip">Go</span>
                </div>
              </div>

              <footer className="stitch-hero-card-footer">
                <a href="#queue" className="stitch-btn-outline pill-btn stitch-flex-1">← Skip</a>
                <a href="#queue" className="stitch-btn-primary pill-btn stitch-flex-1">Auto apply →</a>
              </footer>
            </motion.article>
          </div>
        </div>
      </section>

      {/* 3-Step Horizontal Workflow Section */}
      <section id="workflow" className="stitch-workflow" ref={workflowRef} aria-label="How Refill works">
        <div className="stitch-workflow-inner">
          <div className="stitch-workflow-grid">
            {[
              {
                icon: BookmarkPlus,
                title: 'Capture',
                text: 'Save roles from Instagram Reels, Telegram channels, or job boards into one clean inbox.',
              },
              {
                icon: Layers,
                title: 'Swipe',
                text: 'Review your morning queue in minutes with skill-match scores and compensation upfront.',
              },
              {
                icon: Send,
                title: 'Send tailored outreach',
                text: 'Generate a role-specific CV and warm intro email ready to send in one motion.',
              },
            ].map(({ icon: Icon, title, text }, idx) => (
              <motion.article
                key={title}
                className="stitch-step-card"
                style={{ y: stepOffsets[idx] }}
                initial={reduced ? false : { opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, amount: 0.2 }}
                transition={{ duration: 0.35, delay: idx * 0.06, ease: enterEase }}
              >
                <div className="stitch-step-icon"><Icon size={19} aria-hidden="true" /></div>
                <div className="stitch-step-copy">
                  <h2>{title}</h2>
                  <p>{text}</p>
                </div>
              </motion.article>
            ))}
          </div>
        </div>
      </section>
    </main>
  )
}
