import { useQuery } from '@tanstack/react-query'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { client } from '../lib/api'
import { useScrollToTop } from '../lib/navigation'
import { useLogout, useSession } from '../lib/session'
import { useSelection } from '../store'
import { Brand } from './Brand'

export function Layout({ children }: { children: React.ReactNode }) {
  const user = useSession()
  const navigate = useNavigate()
  const clearSelection = useSelection((state) => state.clear)
  const logout = useLogout()
  const config = useQuery({ queryKey: ['config'], queryFn: client.config, staleTime: Infinity })

  useScrollToTop()

  function logOut() {
    // Leave first: a protected page left open would answer the sign-out by
    // sending the traveller to the login page.
    navigate('/')
    logout.mutate(undefined, { onSuccess: clearSelection })
  }

  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className="topbar">
        <Brand />
        <nav aria-label="Main navigation">
          <NavLink to="/">Find buses</NavLink>
          {user && <NavLink to="/my-bookings">My bookings</NavLink>}
        </nav>
        <div className="account">
          {user ? (
            <>
              <span className="user-name">Hi, {user.name.split(' ')[0]}</span>
              <button className="link-button" onClick={logOut} disabled={logout.isPending}>
                {logout.isPending ? 'Logging out…' : logout.isError ? 'Retry log out' : 'Log out'}
              </button>
            </>
          ) : (
            <>
              <Link to="/login">Log in</Link>
              {config.data?.registrationEnabled && (
                <Link className="small-cta" to="/register">
                  Create account
                </Link>
              )}
            </>
          )}
        </div>
      </header>

      {children}

      <footer>
        <strong>VoyageBus</strong>
        <span>A simulated booking environment. No payment is collected.</span>
        <span>Prices shown in INR · Times shown in IST</span>
      </footer>

      {user && (
        <nav className="mobile-nav" aria-label="Mobile navigation">
          <NavLink to="/">Find buses</NavLink>
          <NavLink to="/my-bookings">My bookings</NavLink>
        </nav>
      )}
    </>
  )
}
