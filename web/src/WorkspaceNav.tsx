import { Bookmark, CheckCheck, Compass, Inbox, LogOut, Plug, Send, UserRound } from 'lucide-react'

const baseTabs = [
  { id: 'queue', title: 'Queue', icon: Inbox },
  { id: 'picked', title: 'Picked by you', icon: Bookmark },
  { id: 'leads', title: 'Leads', icon: Bookmark },
  { id: 'applied', title: 'Applied', icon: CheckCheck },
]

const accountTabs = [
  { id: 'profile', title: 'Profile & Resume', icon: UserRound },
  { id: 'integrations', title: 'Integrations', icon: Plug },
]

export const tabs = [...baseTabs, ...accountTabs]

export function WorkspaceNav({ tab, personal, onSignOut }: { tab: string, personal: boolean, onSignOut?: () => void }) {
  const prefix = personal ? '#account/' : '#'
  const navTabs = personal
    ? [...baseTabs, { id:'chat',title:'Chat',icon:Send }, { id: 'referrals', title: 'Referrals', icon: Send }, { id: 'social', title: 'Social leads', icon: Send }, ...accountTabs]
    : tabs
  return <nav className="workspace-nav" aria-label={personal ? 'Personal workspace' : 'Workspace'}>
    {navTabs.map(({ id, title, icon: Icon }) => <a key={id} href={prefix + id} aria-current={tab === id ? 'page' : undefined}><Icon/><span>{title}</span></a>)}
    <a href="#discover" aria-current={tab === 'discover' ? 'page' : undefined}><Compass/><span>Open roles</span></a>
    {onSignOut && <button type="button" className="nav-signout" onClick={onSignOut}><LogOut/><span>Sign out</span></button>}
  </nav>
}
