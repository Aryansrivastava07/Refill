type Entry = { status: string; jobLead: {
  id: string; sourceType: string; company: string; role: string; location: string; applyUrl: string | null
} }

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9+#]+/g, ' ').trim()

export function opportunityKeys(job: Entry['jobLead']) {
  const keys: string[] = []
  try {
    const url = new URL(job.applyUrl || '')
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|ref$|source$|gh_src$|trk$|fbclid$)/i.test(key)) url.searchParams.delete(key)
    }
    url.searchParams.sort()
    const path = url.pathname.replace(/\/+$/, '')
    if (url.search || (path && !/^\/(jobs?|careers?|apply)$/i.test(path)))
      keys.push('link:' + url.hostname.replace(/^www\./, '') + path + url.search + url.hash)
  } catch { /* A social capture can lack an application link. */ }
  const company = normalize(job.company).replace(/ (pvt ltd|private limited|inc|ltd)$/, '')
  const role = normalize(job.role)
  const location = normalize(job.location).replace('bengaluru', 'bangalore').replace(/ india$/, '')
  if (company && !/^(unknown|employer|company|unspecified)/.test(company) && role && location &&
      !/^(unspecified|unknown|india|not specified)$/.test(location))
    keys.push('role:' + [company, role, location].join('|'))
  return keys
}

export function duplicateIndex(rows: Entry[]) {
  const groups = new Map<string, Entry[]>()
  for (const row of rows) {
    for (const key of opportunityKeys(row.jobLead)) {
      const group = groups.get(key) || []
      group.push(row)
      groups.set(key, group)
    }
  }
  return (id: string, job: Entry['jobLead']) => {
    const others = opportunityKeys(job).flatMap(key => groups.get(key) || []).filter(row => row.jobLead.id !== id)
    if (!others.length) return undefined
    return { sources: [...new Set(others.map(row => row.jobLead.sourceType))], applied: others.some(row => row.status === 'APPLIED') }
  }
}
