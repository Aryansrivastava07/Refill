import { BookmarkCheck, Briefcase, CheckCircle2, Compass, Inbox, LogOut, MessageSquare, Sliders, Sparkles, UserRound, Users } from 'lucide-react'
import { motion } from 'motion/react'

const baseTabs = [
  { id: 'queue', title: 'Queue', icon: Inbox },
  { id: 'picked', title: 'Picked', icon: BookmarkCheck },
  { id: 'leads', title: 'Leads', icon: Briefcase },
  { id: 'applied', title: 'Applied', icon: CheckCircle2 },
]

const accountTabs = [
  { id: 'profile', title: 'Profile', icon: UserRound },
  { id: 'integrations', title: 'Settings', icon: Sliders },
]

export const tabs = [...baseTabs, ...accountTabs]

export function WorkspaceNav({ tab, personal, onSignOut }: { tab: string, personal: boolean, onSignOut?: () => void }) {
  const prefix = personal ? '#account/' : '#'
  const navTabs = personal
    ? [
        ...baseTabs,
        { id: 'social', title: 'Social', icon: Sparkles },
        { id: 'chat', title: 'Chat', icon: MessageSquare },
        { id: 'referrals', title: 'Referrals', icon: Users },
        ...accountTabs,
      ]
    : tabs

  const layoutGroup = personal ? 'personal-nav' : 'demo-nav'

  return (
    <div className="workspace-nav-wrap">
      <nav className="workspace-nav" aria-label={personal ? 'Personal workspace' : 'Workspace'}>
        {navTabs.map(({ id, title, icon: Icon }) => {
          const active = tab === id
          return (
            <a key={id} href={prefix + id} aria-current={active ? 'page' : undefined} className={active ? 'nav-pill active' : 'nav-pill'}>
              {active && (
                <motion.span
                  layoutId={layoutGroup}
                  className="nav-pill-bg"
                  transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                  aria-hidden="true"
                />
              )}
              <Icon size={15} />
              <span>{title}</span>
            </a>
          )
        })}
        <a href="#discover" aria-current={tab === 'discover' ? 'page' : undefined} className={tab === 'discover' ? 'nav-pill active' : 'nav-pill'}>
          {tab === 'discover' && (
            <motion.span
              layoutId={layoutGroup}
              className="nav-pill-bg"
              transition={{ type: 'spring', stiffness: 420, damping: 34 }}
              aria-hidden="true"
            />
          )}
          <Compass size={15} />
          <span>Open roles</span>
        </a>
        {onSignOut && (
          <button type="button" className="nav-signout" onClick={onSignOut} title="Sign out">
            <LogOut size={15} />
            <span>Sign out</span>
          </button>
        )}
      </nav>
    </div>
  )
}
