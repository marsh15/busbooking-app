import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import axios from 'axios'
import { beforeEach, expect, it, vi } from 'vitest'

const sent: Array<{ url?: string; token?: unknown }> = []
let validToken = ''
let issued = 0

async function server(config: InternalAxiosRequestConfig) {
  const reply = (status: number, data: unknown) => {
    const response = { status, data, statusText: '', headers: {}, config }
    if (status < 400) return response
    throw new AxiosError('failed', undefined, config, undefined, response)
  }
  if (config.url === '/auth/csrf') {
    validToken = `token-${(issued += 1)}`
    return reply(200, { data: { token: validToken } })
  }
  const token = config.headers['x-csrf-token']
  sent.push({ url: config.url, token })
  return token === validToken ? reply(200, { data: {} }) : reply(403, { error: { code: 'CSRF_INVALID' } })
}

beforeEach(() => {
  sent.length = 0
  issued = 0
  vi.resetModules()
  axios.defaults.adapter = server
})

it('sends a CSRF token with a first-time visitor’s search', async () => {
  const { client } = await import('./api')
  await client.parse('Kochi to Chennai')
  expect(sent).toEqual([{ url: '/ai/parse-search', token: 'token-1' }])
})

it('fetches a new token and retries once when the old one is rejected', async () => {
  const { client } = await import('./api')
  await client.parse('Kochi to Chennai')
  validToken = 'rotated-elsewhere'
  await client.logout()
  expect(sent.slice(1).map(({ token }) => token)).toEqual(['token-1', 'token-2'])
})
