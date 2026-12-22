import { Component, type ReactNode } from 'react'

/**
 * Last resort for a render error or a page chunk that no longer exists after a
 * new deployment. Without it, either one leaves a blank page.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main id="main-content" className="page-shell">
        <div className="empty-state" role="alert">
          <h1>This page didn’t load.</h1>
          <p>Reload to get the latest version. Your bookings are safe.</p>
          <button type="button" className="primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </main>
    )
  }
}
