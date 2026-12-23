import { addDays, istDate } from '../utils/ist.js'
import { z } from 'zod'
import { logger } from '../config/logger.js'

export interface ParsedSearch {
  source: string | null
  destination: string | null
  date: string | null
  timePreference: string | null
  busType: 'SLEEPER' | 'SEATER' | null
  isAc: boolean | null
  maxPrice: number | null
  provider: 'fallback' | 'openai'
  warnings: string[]
}
const cities = [
  'Hyderabad',
  'Vijayawada',
  'Bengaluru',
  'Chennai',
  'Coimbatore',
  'Kochi',
  'Thiruvananthapuram',
  'Visakhapatnam',
]
const aliases: Record<string, string> = {
  bangalore: 'Bengaluru',
  trivandrum: 'Thiruvananthapuram',
  vizag: 'Visakhapatnam',
  hyd: 'Hyderabad',
  cochin: 'Kochi',
}
const cityNames = new Map([
  ...cities.map((city) => [city.toLowerCase(), city] as const),
  ...Object.entries(aliases),
])
const cityPattern = new RegExp(`\\b(?:${[...cityNames.keys()].join('|')})\\b`, 'g')
const MISSING_CITY_WARNING = 'Add both a source and destination to see matching buses.'

/**
 * Reads direction from the word before each city ("to Chennai from Bengaluru"),
 * then falls back to the order in which the cities appear.
 */
function journeyIn(query: string) {
  const mentions = [...query.matchAll(cityPattern)].map((match) => ({
    city: cityNames.get(match[0])!,
    cue: /\b(from|to)\s+$/.exec(query.slice(0, match.index))?.[1],
  }))
  let source = mentions.find((mention) => mention.cue === 'from')?.city
  let destination = mentions.find((mention) => mention.cue === 'to' && mention.city !== source)?.city
  source ??= mentions.find((mention) => mention.city !== destination)?.city
  destination ??= mentions.find((mention) => mention.city !== source)?.city
  return { source: source ?? null, destination: destination ?? null }
}

function dateIn(query: string) {
  if (/\bday after tomorrow\b/.test(query)) return addDays(istDate(), 2)
  if (/\btomorrow\b/.test(query)) return addDays(istDate(), 1)
  if (/\b(?:today|tonight)\b/.test(query)) return istDate()
  return null
}

function maxPriceIn(query: string) {
  // Indian and western digit grouping both use commas: ₹1,200 or ₹1,00,000.
  const amount = /(?:under|below|less than)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*)/.exec(query)?.[1]
  return Number(amount?.replaceAll(',', '')) || null
}

export function parseSearchFallback(query: string): ParsedSearch {
  const clean = query.toLowerCase()
  const { source, destination } = journeyIn(clean)
  return {
    source,
    destination,
    date: dateIn(clean),
    timePreference: /morning|afternoon|evening|night/.exec(clean)?.[0] ?? null,
    busType: clean.includes('sleeper') ? 'SLEEPER' : clean.includes('seater') ? 'SEATER' : null,
    isAc: /non[- ]?ac|without ac/.test(clean) ? false : /\bac\b|air ?conditioned/.test(clean) ? true : null,
    maxPrice: maxPriceIn(clean),
    provider: 'fallback',
    warnings: source && destination ? [] : [MISSING_CITY_WARNING],
  }
}

const structuredSchema = z.object({
  source: z.enum(cities as [string, ...string[]]).nullable(),
  destination: z.enum(cities as [string, ...string[]]).nullable(),
  date: z.iso.date().nullable(),
  timePreference: z.enum(['morning', 'afternoon', 'evening', 'night']).nullable(),
  busType: z.enum(['SLEEPER', 'SEATER']).nullable(),
  isAc: z.boolean().nullable(),
  maxPrice: z.number().int().positive().nullable(),
})

/** The raw HTTP API nests its text; `output_text` exists only in OpenAI's SDKs. */
interface OpenAiResponse {
  output?: Array<{ content?: Array<{ type: string; text?: string }> }>
}
const outputText = (body: OpenAiResponse) =>
  body.output?.flatMap((item) => item.content ?? []).find((part) => part.type === 'output_text')?.text

const OPENAI_TIMEOUT_MS = 8_000

export async function parseSearch(query: string): Promise<ParsedSearch> {
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) return parseSearchFallback(query)
  try {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      signal: AbortSignal.timeout(OPENAI_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-5.4-nano',
        input: `Extract only supported VoyageBus search fields. Today in Asia/Kolkata is ${istDate()}. Resolve today/tomorrow to YYYY-MM-DD. Only use these cities: ${cities.join(', ')}. Never invent availability. User query: ${query}`,
        text: {
          format: {
            type: 'json_schema',
            name: 'voyagebus_search',
            strict: true,
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: ['string', 'null'], enum: [...cities, null] },
                destination: { type: ['string', 'null'], enum: [...cities, null] },
                date: { type: ['string', 'null'] },
                timePreference: {
                  type: ['string', 'null'],
                  enum: ['morning', 'afternoon', 'evening', 'night', null],
                },
                busType: { type: ['string', 'null'], enum: ['SLEEPER', 'SEATER', null] },
                isAc: { type: ['boolean', 'null'] },
                maxPrice: { type: ['integer', 'null'] },
              },
              required: ['source', 'destination', 'date', 'timePreference', 'busType', 'isAc', 'maxPrice'],
            },
          },
        },
      }),
    })
    if (!response.ok) throw new Error(`OpenAI returned ${response.status}`)
    const text = outputText((await response.json()) as OpenAiResponse)
    if (!text) throw new Error('OpenAI returned no text')
    const fields = structuredSchema.parse(JSON.parse(text))
    return {
      ...fields,
      provider: 'openai',
      warnings: fields.source && fields.destination ? [] : [MISSING_CITY_WARNING],
    }
  } catch (error) {
    // Structured fallback event; the raw search text never enters telemetry.
    logger.info('parser_fallback', {
      reason: error instanceof Error ? error.name : 'unknown',
      queryLength: query.length,
    })
    const fallback = parseSearchFallback(query)
    return {
      ...fallback,
      warnings: ['AI parsing was unavailable, so we used the offline trip parser.', ...fallback.warnings],
    }
  }
}
