import { z } from 'zod'

// Zod tests for `eval` support before compiling a schema. The site's content
// security policy blocks that test and reports it as a violation.
z.config({ jitless: true })

export { z }
