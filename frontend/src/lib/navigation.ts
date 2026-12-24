import { useEffect } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'

const SITE = 'VoyageBus'

/** Names the page in the tab, the history list and screen readers. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · ${SITE}`
  }, [title])
}

/** A new page starts at its top. Back and forward keep the browser's position. */
export function useScrollToTop() {
  const { pathname } = useLocation()
  const navigation = useNavigationType()
  useEffect(() => {
    if (navigation !== 'POP') window.scrollTo({ top: 0, behavior: 'instant' })
  }, [pathname, navigation])
}
