import { addDays, istDate } from '../utils/ist.js'
import { z } from 'zod'
import { logger } from '../config/logger.js'
import { cities, cityNames } from './cities.js'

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
const cityPattern = new RegExp(`\\b(?:${[...cityNames.keys()].join('|')})\\b`, 'g')

/** What the traveller still has to check. Shared by both parsers. */
const warningsFor = ({
  source,
  destination,
  date,
}: Pick<ParsedSearch, 'source' | 'destination' | 'date'>) => [
  ...(source && destination ? [] : ['Add both a source and destination to see matching buses.']),
  ...(date ? [] : ['We could not read a travel date. Check the date before searching.']),
]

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

// A number followed by one of these counts something other than rupees. "1000 day
// after tomorrow" is the exception: there the word starts a date.
const OTHER_UNITS = String.raw`(?:h|hrs?|hours?|mins?|minutes?|days?(?!\s+after)|seats?|people|persons?|pax|passengers?|adults?|travell?ers?|kms?|stops?)\b`
const priceCap = new RegExp(
  String.raw`\b(?:under|below|less than|within|up ?to|at most|max(?:imum)?)\s*(?:₹|rs\.?|inr)?\s*` +
    String.raw`(\d[\d,]*(?:\.\d+)?)(?![\d.]*\d)\s*(k\b)?(?![\s-]*${OTHER_UNITS})`,
)

function maxPriceIn(query: string) {
  const match = priceCap.exec(query)
  if (!match) return null
  // Indian and western digit grouping both use commas: ₹1,200 or ₹1,00,000.
  return Math.round(Number(match[1]!.replaceAll(',', '')) * (match[2] ? 1_000 : 1)) || null
}

const AC = String.raw`(?:ac|a\/c|air[- ]?condition(?:ed|ing))\b`
const withoutAc = new RegExp(
  String.raw`\b(?:non|no|without|(?:not|don['’]?t) (?:want|need)|no need (?:for|of))[\s-]*(?:an? )?${AC}` +
    String.raw`|\b${AC} (?:is )?not (?:required|needed|necessary)`,
)
const withAc = new RegExp(String.raw`\b${AC}`)

function acIn(query: string) {
  if (withoutAc.test(query)) return false
  return withAc.test(query) ? true : null
}

export function parseSearchFallback(query: string): ParsedSearch {
  const clean = query.toLowerCase()
  const journey = { ...journeyIn(clean), date: dateIn(clean) }
  return {
    ...journey,
    timePreference: /morning|afternoon|evening|night/.exec(clean)?.[0] ?? null,
    busType: clean.includes('sleeper') ? 'SLEEPER' : clean.includes('seater') ? 'SEATER' : null,
    isAc: acIn(clean),
    maxPrice: maxPriceIn(clean),
    provider: 'fallback',
    warnings: warningsFor(journey),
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
      warnings: warningsFor(fields),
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
