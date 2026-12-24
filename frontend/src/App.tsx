import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Layout } from './components/Layout'
import { HomePage } from './pages/Home'
import { useSession } from './lib/session'

// Home is not lazy: logging out goes there, and while a chunk loads React Router
// keeps the old protected page mounted, which would redirect to the login page.
const AuthPage = lazy(async () => ({ default: (await import('./pages/Auth')).AuthPage }))
const BusDetailsPage = lazy(async () => ({ default: (await import('./pages/BusDetails')).BusDetailsPage }))
const CheckoutPage = lazy(async () => ({ default: (await import('./pages/Checkout')).CheckoutPage }))
const ConfirmationPage = lazy(async () => ({ default: (await import('./pages/Bookings')).ConfirmationPage }))
const MyBookingsPage = lazy(async () => ({ default: (await import('./pages/Bookings')).MyBookingsPage }))
const NotFoundPage = lazy(async () => ({ default: (await import('./pages/NotFound')).NotFoundPage }))
const SearchPage = lazy(async () => ({ default: (await import('./pages/Search')).SearchPage }))

function PageFallback() {
  return (
    <main id="main-content" className="page-shell">
      <div className="skeleton detail-skeleton" role="status" aria-label="Loading page" />
    </main>
  )
}

function Protected({ children }: { children: React.ReactNode }) {
  const user = useSession()
  const location = useLocation()

  if (user === undefined) {
    return (
      <main id="main-content" className="page-shell">
        <div className="skeleton detail-skeleton" role="status" aria-label="Restoring your session" />
      </main>
    )
  }

  return user ? (
    <>{children}</>
  ) : (
    <Navigate
      to="/login"
      state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      replace
    />
  )
}

export default function App() {
  return (
    <Layout>
      <Suspense fallback={<PageFallback />}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/search" element={<SearchPage />} />
          <Route path="/bus/:busId" element={<BusDetailsPage />} />
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/register" element={<AuthPage mode="register" />} />
          <Route
            path="/checkout/:tripId"
            element={
              <Protected>
                <CheckoutPage />
              </Protected>
            }
          />
          <Route
            path="/booking-confirmation/:bookingGroupId"
            element={
              <Protected>
                <ConfirmationPage />
              </Protected>
            }
          />
          <Route
            path="/my-bookings"
            element={
              <Protected>
                <MyBookingsPage />
              </Protected>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </Suspense>
    </Layout>
  )
}
