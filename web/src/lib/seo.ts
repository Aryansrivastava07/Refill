export interface RouteSeo {
  title: string
  description: string
  robots: string
}

const PUBLIC_ROBOTS = 'index, follow, max-image-preview:large, max-snippet:-1'
const PRIVATE_ROBOTS = 'noindex, nofollow'

const ROUTE_SEO: Record<string, RouteSeo> = {
  '': {
    title: 'referFill — Social-to-Application Job Workspace & Morning Queue',
    description:
      'Turn saved Instagram hiring Reels, Telegram leads, and Greenhouse, Lever, or Ashby boards into a 60-second morning application queue with 1-click Gmail pitches, referral DMs, and ATS autofill.',
    robots: PUBLIC_ROBOTS,
  },
  discover: {
    title: 'Open Tech & India-Eligible Remote Roles — referFill',
    description:
      'Browse fresh, verified open engineering and product roles aggregated from Greenhouse, Lever, Ashby, Himalayas, and Remotive on referFill.',
    robots: PUBLIC_ROBOTS,
  },
  queue: {
    title: 'Interactive Demo Queue — referFill',
    description:
      'Try referFill with six pre-ranked sample jobs, parsed Instagram hiring Reels, and pre-drafted Gmail cold emails and referral DMs—no sign-up required.',
    robots: PRIVATE_ROBOTS,
  },
  leads: {
    title: 'Demo Saved Leads & Reels — referFill',
    description: 'Explore parsed Instagram Reels and curated ATS leads inside the referFill guest demo.',
    robots: PRIVATE_ROBOTS,
  },
  profile: {
    title: 'Demo Candidate Profile & Resume — referFill',
    description: 'Preview a structured candidate profile parsed from a sample resume in referFill.',
    robots: PRIVATE_ROBOTS,
  },
  integrations: {
    title: 'Demo Integrations & Digest Settings — referFill',
    description: 'Explore Telegram capture, encrypted BYOK Gemini storage, Chrome extension autofill, and morning digest preferences in referFill.',
    robots: PRIVATE_ROBOTS,
  },
}

function setMeta(attr: 'name' | 'property', key: string, content: string) {
  let tag = document.head.querySelector(`meta[${attr}="${key}"]`)
  if (!tag) {
    tag = document.createElement('meta')
    tag.setAttribute(attr, key)
    document.head.appendChild(tag)
  }
  tag.setAttribute('content', content)
}

export function applyRouteSeo(routeId: string) {
  const entry = routeId.startsWith('account/')
    ? {
        title: 'Personal Workspace — referFill',
        description: 'Your private referFill job queue, saved leads, parsed resume, and integrations.',
        robots: PRIVATE_ROBOTS,
      }
    : (ROUTE_SEO[routeId] ?? ROUTE_SEO[''])

  document.title = entry.title
  setMeta('name', 'description', entry.description)
  setMeta('name', 'robots', entry.robots)
  setMeta('property', 'og:title', entry.title)
  setMeta('property', 'og:description', entry.description)
}
