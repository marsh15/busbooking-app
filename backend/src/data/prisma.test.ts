import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { prisma } from './prisma.js'

afterAll(() => prisma.$disconnect())

// The driver writes values into the SQL text, so its escaping is what keeps
// input from being run as SQL.
it.each([
  ['quotes and comments', `O'Brien" OR 1=1; DROP TABLE Trip; -- /* #`],
  ['backslashes', `\\' OR 1=1 -- \\\\' \\`],
  ['placeholders and wildcards', '? :name $1 %_ ``'],
  ['control characters', 'a\0b\n\r\t\u001ac'],
  ['other scripts and emoji', 'संतोष 名前 🚌'],
])('stores and finds %s exactly as typed', async (_kind, name) => {
  const email = `escaping-${randomUUID()}@example.com`
  const { id } = await prisma.user.create({
    data: { name, email, passwordHash: 'unused' },
  })
  try {
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).name).toBe(name)
    expect(
      await prisma.user.findMany({
        where: { email, name },
        select: { id: true },
      }),
    ).toEqual([{ id }])
    expect(await prisma.user.count({ where: { email: name } })).toBe(0)
  } finally {
    await prisma.user.delete({ where: { id } })
  }
})
