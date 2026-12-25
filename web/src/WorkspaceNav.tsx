import { useEffect, useRef, useState } from 'react'
import { ChevronDown, LogOut, Menu, Moon, Puzzle, Sun, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'

const baseTabs = [
  { id: 'queue', title: 'Queue' },
  { id: 'picked', title: 'Picked' },
  { id: 'leads', title: 'Leads' },
  { id: 'applied', title: 'Applied' },
]

const secondaryPersonalTabs = [
  { id: 'insights', title: 'Insights' },
  { id: 'marketplace', title: 'Marketplace' },
  { id: 'missed', title: 'Missed' },
  { id: 'review', title: 'Needs review' },
  { id: 'social', title: 'Social leads' },
  { id: 'chat', title: 'Chat' },
  { id: 'referrals', title: 'Referrals' },
  { id: 'profile', title: 'Profile' },
  { id: 'integrations', title: 'Settings' },
]

const secondaryDemoTabs = [
  { id: 'profile', title: 'Profile' },
  { id: 'integrations', title: 'Settings' },
]

export const tabs = [...baseTabs, ...secondaryDemoTabs]

function BrandSvg() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="2.5" y="2.5" width="11" height="11" rx="3" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5.5 8.2L7.3 10L10.8 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function AppHeader({
  tab,
  personal,
  dark,
  onToggleDark,
  session,
  userName,
  onSignOut,
}: {
  tab: string
  personal: boolean
  dark: boolean
  onToggleDark: () => void
  session: 'unknown' | 'guest' | 'member'
  userName?: string
  onSignOut?: () => void
}) {
  const [moreOpen, setMoreOpen] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    setMoreOpen(false)
    setMobileOpen(false)
  }, [tab])

  useEffect(() => {
    if (!moreOpen) return
    const close = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [moreOpen])

  const prefix = personal ? '#account/' : '#'
  const inWorkspace = Boolean(tab)
  const primaryTabs = personal ? [{ id: 'home', title: 'Home' }, ...baseTabs] : baseTabs
  const moreItems = personal ? secondaryPersonalTabs : secondaryDemoTabs
  const moreActive = moreItems.some(t => t.id === tab)
  const initials = (userName || '').trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase() || '')
    .join('') || 'RF'

  return (
    <header className="stitch-header">
      <div className="stitch-header-inner">
        <a href="#" className="stitch-brand" aria-label="Refill home">
          <span className="stitch-brand-mark"><BrandSvg /></span>
          <span className="stitch-brand-text">Refill</span>
        </a>

        {!inWorkspace ? (
          <nav aria-label="Landing navigation" className="stitch-landing-nav">
            <a href="#workflow">Workflow</a>
            <a href="#preview">Swipe Queue</a>
            <a href="#discover">Open Roles</a>
            <a href="#account/extension">Chrome extension</a>
          </nav>
        ) : (
          <nav aria-label="Workspace navigation" className="stitch-nav-bar">
            {primaryTabs.map(item => {
              const active = tab === item.id
              return (
                <a
                  key={item.id}
                  href={prefix + item.id}
                  aria-current={active ? 'page' : undefined}
                  className={'stitch-nav-item' + (active ? ' is-active' : '')}
                >
                  {active && (
                    <motion.span
                      layoutId="stitch-active-tab"
                      className="stitch-nav-pill"
                      transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{item.title}</span>
                </a>
              )
            })}
            <a
              href="#discover"
              aria-current={tab === 'discover' ? 'page' : undefined}
              className={'stitch-nav-item' + (tab === 'discover' ? ' is-active' : '')}
            >
              {tab === 'discover' && (
                <motion.span
                  layoutId="stitch-active-tab"
                  className="stitch-nav-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                  aria-hidden="true"
                />
              )}
              <span>Open Roles</span>
            </a>

            <a href="#account/extension" aria-current={tab === 'extension' ? 'page' : undefined}
              className={'stitch-nav-item extension-link' + (tab === 'extension' ? ' is-active' : '')}>
              <Puzzle size={15}/> Extension
            </a>

            <div className="stitch-more-wrap" ref={moreRef}>
              <button
                type="button"
                aria-expanded={moreOpen}
                aria-haspopup="true"
                className={'stitch-nav-item' + (moreActive ? ' is-active' : '')}
                onClick={() => setMoreOpen(o => !o)}
              >
                {moreActive && (
                  <motion.span
                    layoutId="stitch-active-tab"
                    className="stitch-nav-pill"
                    transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                    aria-hidden="true"
                  />
                )}
                <span>More</span>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
              <AnimatePresence>
                {moreOpen && (
                  <motion.div
                    role="menu"
                    className="stitch-more-menu"
                    initial={{ opacity: 0, y: 6, scale: 0.97 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 4, scale: 0.97 }}
                    transition={{ duration: 0.14 }}
                  >
                    {moreItems.map(item => (
                      <a
                        key={item.id}
                        href={prefix + item.id}
                        role="menuitem"
                        className={'stitch-more-link' + (tab === item.id ? ' is-active' : '')}
                        onClick={() => setMoreOpen(false)}
                      >
                        {item.title}
                      </a>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </nav>
        )}

        <div className="stitch-header-right">
          {tab && tab !== 'discover' && !personal && <span className="stitch-chip">Guest demo</span>}

          <button
            type="button"
            className="stitch-icon-btn"
            aria-label={dark ? 'Use light theme' : 'Use dark theme'}
            onClick={onToggleDark}
          >
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </button>

          {!inWorkspace ? (
            <a className="stitch-btn-primary pill-btn btn-compact" href="#account/home">
              {session === 'member' ? 'Open Workspace' : session === 'guest' ? 'Sign In' : 'Open Workspace'}
            </a>
          ) : (
            <>
              {onSignOut && (
                <div className="stitch-user-wrap">
                  <span className="stitch-avatar" title={userName || 'Account'}>{initials}</span>
                  <button type="button" className="stitch-signout" onClick={onSignOut}>
                    <span>Sign out</span>
                  </button>
                </div>
              )}
              <button
                type="button"
                className="stitch-icon-btn stitch-mobile-menu-btn"
                aria-label="Toggle workspace menu"
                aria-expanded={mobileOpen}
                onClick={() => setMobileOpen(o => !o)}
              >
                {mobileOpen ? <X size={18} /> : <Menu size={18} />}
              </button>
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {inWorkspace && mobileOpen && (
          <motion.div
            className="stitch-mobile-drawer"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18 }}
          >
            <div className="stitch-mobile-links">
              {[...primaryTabs, { id: 'discover', title: 'Open Roles', isDiscover: true }, ...moreItems].map(item => (
                <a
                  key={item.id}
                  href={'isDiscover' in item ? '#discover' : prefix + item.id}
                  className={tab === item.id ? 'is-active' : undefined}
                  onClick={() => setMobileOpen(false)}
                >
                  {item.title}
                </a>
              ))}
              {onSignOut && (
                <button type="button" className="stitch-mobile-signout" onClick={() => { setMobileOpen(false); onSignOut() }}>
                  <LogOut size={15} /> Sign out
                </button>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  )
}

/** Kept as no-op compatibility export where pages render AppHeader from the shell. */
export function WorkspaceNav(_props: { tab: string, personal: boolean, onSignOut?: () => void }) {
  return null
}
