// The page each person has chosen to start on (Profile → Settings).

export function startLocation(user: any) {
  // The mark lets the Agent page step aside in projects that have no Agent.
  return user?.contact?.ui?.startPage === 'agent'
    ? { name: 'agent', state: { startPage: true } }
    : { name: 'dashboard' }
}

export function openedAsStartPage(): boolean {
  return window.history.state?.startPage === true
}

/** False when this window is being refreshed or restored, which keeps its page. */
export function isFreshVisit(): boolean {
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  return !entry || entry.type === 'navigate'
}
