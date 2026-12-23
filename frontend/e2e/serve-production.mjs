// Serves the production build with the rewrites and headers from vercel.json,
// sending /api to the local backend. The dev server answers every path with the
// app, so it cannot reveal a missing rewrite or a policy that blocks a script.
import { createReadStream, readFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, request as proxyRequest } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

const API = { host: '127.0.0.1', port: 4000 }
const PORT = 4173
const dist = fileURLToPath(new URL('../dist', import.meta.url))
const config = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'))
const matches = (source, path) => new RegExp(`^${source}$`).test(path)
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
}
const isFile = (path) =>
  stat(path).then(
    (entry) => entry.isFile(),
    () => false,
  )

createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost')
  for (const rule of config.headers.filter(({ source }) => matches(source, pathname)))
    for (const { key, value } of rule.headers) response.setHeader(key, value)

  // Vercel looks for a file first, then applies the first matching rewrite.
  let file = join(dist, normalize(pathname))
  if (!(await isFile(file))) {
    const rewrite = config.rewrites.find(({ source }) => matches(source, pathname))
    if (rewrite?.destination.startsWith('http')) {
      const upstream = proxyRequest(
        { ...API, path: request.url, method: request.method, headers: request.headers },
        (answer) => {
          response.writeHead(answer.statusCode, answer.headers)
          answer.pipe(response)
        },
      )
      upstream.on('error', () => response.writeHead(502).end())
      request.pipe(upstream)
      return
    }
    if (!rewrite) {
      response.writeHead(404).end('Not found')
      return
    }
    file = join(dist, rewrite.destination)
  }
  response.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream')
  createReadStream(file).pipe(response)
}).listen(PORT, '127.0.0.1')
