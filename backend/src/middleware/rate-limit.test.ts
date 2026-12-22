import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createLimiter } from './rate-limit.js'

const buildApp = (limit: number) => {
  const app = express()
  app.use(createLimiter({ windowMs: 60_000, limit, skip: () => false }))
  app.get('/', (_request, response) => {
    response.sendStatus(200)
  })
  return (headers: Record<string, string>) => request(app).get('/').set(headers)
}
const vercel = '198.51.100.1'

describe('rate limit client identity', () => {
  it('counts visitors behind the same Vercel address separately', async () => {
    const send = buildApp(1)
    const first = { 'cf-connecting-ip': vercel, 'x-vercel-forwarded-for': '203.0.113.1' }
    const second = { 'cf-connecting-ip': vercel, 'x-vercel-forwarded-for': '203.0.113.2' }
    expect((await send(first)).status).toBe(200)
    expect((await send(first)).status).toBe(429)
    expect((await send(second)).status).toBe(200)
  })

  it('counts direct callers by their Cloudflare address', async () => {
    const send = buildApp(1)
    expect((await send({ 'cf-connecting-ip': '203.0.113.1' })).status).toBe(200)
    expect((await send({ 'cf-connecting-ip': '203.0.113.2' })).status).toBe(200)
    expect((await send({ 'cf-connecting-ip': '203.0.113.1' })).status).toBe(429)
  })

  it('still limits a caller who forges a new visitor address each time', async () => {
    const send = buildApp(1)
    const statuses: number[] = []
    for (let i = 1; i <= 11; i++) {
      const response = await send({
        'cf-connecting-ip': '203.0.113.9',
        'x-vercel-forwarded-for': `192.0.2.${i}`,
      })
      statuses.push(response.status)
    }
    expect(statuses).toEqual([...Array<number>(10).fill(200), 429])
  })

  it('falls back to the socket address when headers are missing or malformed', async () => {
    const send = buildApp(1)
    expect((await send({})).status).toBe(200)
    expect((await send({ 'x-vercel-forwarded-for': 'not-an-ip' })).status).toBe(429)
  })
})
