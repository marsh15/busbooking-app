import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseSearch } from './ai-parser.js'

const fields = {
  source: 'Kochi',
  destination: 'Thiruvananthapuram',
  date: null,
  timePreference: 'morning',
  busType: null,
  isAc: true,
  maxPrice: 900,
}
const respondWith = (body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(body)),
  )

beforeEach(() => vi.stubEnv('OPENAI_API_KEY', 'test-key'))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('OpenAI search parsing', () => {
  const noDate = 'We could not read a travel date. Check the date before searching.'

  it('reads the text nested in a raw Responses API body', async () => {
    respondWith({
      output: [
        { type: 'reasoning', summary: [] },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(fields) }] },
      ],
    })
    expect(await parseSearch('AC bus Kochi to Trivandrum')).toEqual({
      ...fields,
      provider: 'openai',
      warnings: [noDate],
    })
  })

  it('falls back and keeps the missing-city warning when the provider answers nothing', async () => {
    respondWith({ output: [] })
    const result = await parseSearch('somewhere sunny')
    expect(result.provider).toBe('fallback')
    expect(result.warnings).toEqual([
      'AI parsing was unavailable, so we used the offline trip parser.',
      'Add both a source and destination to see matching buses.',
      noDate,
    ])
  })

  it('gives the provider a deadline so a hung call cannot hang the search', async () => {
    respondWith({ output: [] })
    await parseSearch('Kochi to Chennai')
    expect(vi.mocked(fetch).mock.calls[0]![1]!.signal).toBeInstanceOf(AbortSignal)
  })
})
