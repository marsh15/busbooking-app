import { useForm, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { Brand } from '../components/Brand'
import { client } from '../lib/api'
import { z } from '../lib/zod'
import { getApiMessage } from '../lib/errors'
import { useTitle } from '../lib/navigation'
import { setSessionUser, useSession } from '../lib/session'
import type { User } from '../types'

const loginSchema = z.object({
  email: z.string().trim().email('Enter a valid email address.'),
  password: z.string().min(8, 'Use at least 8 characters.').max(128, 'Use at most 128 characters.'),
})
const registerSchema = loginSchema.extend({
  name: z.string().trim().min(2, 'Tell us what to call you.').max(60, 'Use at most 60 characters.'),
})
type AuthValues = z.infer<typeof registerSchema>

export function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const isRegister = mode === 'register'
  useTitle(isRegister ? 'Create account' : 'Log in')
  const schema = isRegister ? registerSchema : loginSchema
  const location = useLocation()
  const queryClient = useQueryClient()
  const user = useSession()
  const config = useQuery({ queryKey: ['config'], queryFn: client.config, staleTime: Infinity })
  const registrationClosed = config.data?.registrationEnabled === false
  const form = useForm<AuthValues>({
    resolver: zodResolver(schema) as unknown as Resolver<AuthValues>,
    defaultValues: { name: '', email: '', password: '' },
  })
  const signIn = ({ user }: { user: User }) => setSessionUser(queryClient, user)
  const mutation = useMutation({
    mutationFn: (values: AuthValues) => (isRegister ? client.register(values) : client.login(values)),
    onSuccess: signIn,
  })
  const demoMutation = useMutation({ mutationFn: client.startDemo, onSuccess: signIn })

  // The one way out of this page: any sign-in, or arriving already signed in.
  if (user) return <Navigate to={(location.state as { from?: string } | null)?.from || '/'} replace />

  return (
    <main id="main-content" className="auth-page">
      <section className="auth-aside" aria-label="VoyageBus account benefits">
        <Brand light />
        <div>
          <p className="eyebrow light">Travel desk</p>
          <h2>One place for every seat and every plan.</h2>
          <p>
            Keep grouped tickets together, return to any booking, and cancel a single traveller when plans
            shift.
          </p>
        </div>
      </section>

      <section className="auth-card">
        <div>
          <p className="eyebrow">{isRegister ? 'Join VoyageBus' : 'Welcome back'}</p>
          <h1>{isRegister ? 'Create your account' : 'Log in to your trips'}</h1>
          <p className="muted">
            {isRegister
              ? 'Your next journey is a few clear steps away.'
              : 'Use your account or open the ready-made demo.'}
          </p>
        </div>

        <button
          className="demo-login"
          type="button"
          onClick={() => demoMutation.mutate()}
          disabled={demoMutation.isPending}
        >
          <span>
            <strong>Start a private demo session</strong>
            <small>Isolated account, lasts 24 hours — no signup</small>
          </span>
          <span aria-hidden="true">{demoMutation.isPending ? 'Opening…' : 'Start →'}</span>
        </button>
        {demoMutation.isError && (
          <p className="form-error" role="alert">
            {getApiMessage(demoMutation.error) || 'Could not open a demo session. Try again.'}
          </p>
        )}

        {isRegister && registrationClosed ? (
          <p className="muted">
            New accounts are closed on this public demo. A private demo session gives you the full booking
            journey.
          </p>
        ) : (
          <form onSubmit={form.handleSubmit((values) => mutation.mutate(values))} noValidate>
            {isRegister && (
              <Field label="Your name" error={form.formState.errors.name?.message}>
                <input
                  {...form.register('name')}
                  autoComplete="name"
                  aria-invalid={!!form.formState.errors.name}
                />
              </Field>
            )}
            <Field label="Email address" error={form.formState.errors.email?.message}>
              <input
                {...form.register('email')}
                type="email"
                autoComplete="email"
                aria-invalid={!!form.formState.errors.email}
              />
            </Field>
            <Field label="Password" error={form.formState.errors.password?.message}>
              <input
                {...form.register('password')}
                type="password"
                aria-invalid={!!form.formState.errors.password}
                autoComplete={isRegister ? 'new-password' : 'current-password'}
              />
            </Field>
            {mutation.isError && (
              <p className="form-error" role="alert">
                {getApiMessage(mutation.error) || 'We could not sign you in. Try again.'}
              </p>
            )}
            <button className="primary wide" disabled={mutation.isPending}>
              {mutation.isPending ? 'Just a moment…' : isRegister ? 'Create account' : 'Log in'}
            </button>
          </form>
        )}
        {(isRegister || !registrationClosed) && (
          <p className="auth-switch">
            {isRegister ? 'Already have an account?' : 'New to VoyageBus?'}{' '}
            <Link to={isRegister ? '/login' : '/register'} state={location.state}>
              {isRegister ? 'Log in' : 'Create one'}
            </Link>
          </p>
        )}
      </section>
    </main>
  )
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error && (
        <small className="form-error" role="alert">
          {error}
        </small>
      )}
    </label>
  )
}
