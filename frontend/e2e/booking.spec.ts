import { expect, test } from '@playwright/test'

// Tests run in parallel, so each booking test uses a route of its own.
async function browseToSeats(page: import('@playwright/test').Page, from: string, to: string) {
  await page.goto('/')
  await page.getByRole('button', { name: `${from} → ${to}` }).click()
  const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(
    new Date(Date.now() + 24 * 60 * 60 * 1000),
  )
  await page.getByLabel('Travel date').fill(tomorrow)
  await page.getByRole('button', { name: /Search buses/ }).click()
  await expect(page.getByRole('heading', { name: `${from} → ${to}` })).toBeVisible()
  await page.getByRole('link', { name: 'View seats' }).first().click()
}

async function startDemoFromCheckout(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: /Continue to traveller details/ }).click()
  // Anonymous travellers are offered a private demo session at the door.
  await expect(page).toHaveURL(/\/login/)
  await page.getByRole('button', { name: /Start a private demo session/ }).click()
  await expect(page).toHaveURL(/\/checkout\//)
}

test('browse publicly, start a demo, hold seats, pay, and partially cancel', async ({ page }) => {
  await browseToSeats(page, 'Hyderabad', 'Bengaluru')

  const available = page.getByRole('button', { name: /Seat .* available/ })
  await available.nth(0).click()
  await available.nth(1).click()
  await startDemoFromCheckout(page)

  // The server now owns the hold: countdown ticks and refresh restores it.
  const countdown = page.getByRole('timer')
  await expect(countdown).toBeVisible()
  await expect(countdown.getByText(/\d{2}:\d{2}/)).toBeVisible()
  await page.reload()
  await expect(countdown).toBeVisible()

  await page.getByLabel('Full name').nth(0).fill('Anita Rao')
  await page.getByLabel('Full name').nth(1).fill('Vikram Rao')
  await page.getByRole('button', { name: /Confirm simulated payment/ }).click()

  await expect(page.getByRole('heading', { name: 'Your seats are reserved.' })).toBeVisible()
  await page.getByRole('link', { name: 'Manage my booking' }).click()
  await page.getByRole('button', { name: 'Cancel ticket' }).first().click()
  await expect(page.getByRole('dialog')).toBeVisible()
  // The quote is server-calculated from the operator's policy windows.
  await expect(page.getByText(/Simulated refund of ₹[\d,]+/)).toBeVisible()
  await expect(page.getByText(/before departure window/, { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Confirm cancellation' }).click()
  await expect(page.getByText('PARTIALLY CANCELLED')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel ticket' }).click()
  await page.getByRole('button', { name: 'Confirm cancellation' }).click()
  await expect(page.getByText('CANCELLED', { exact: true })).toBeVisible()
})

test('the booking journey works on a narrow mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await browseToSeats(page, 'Bengaluru', 'Chennai')

  const available = page.getByRole('button', { name: /Seat .* available/ })
  await available.nth(0).click()
  await startDemoFromCheckout(page)

  await expect(page.getByRole('timer')).toBeVisible()
  // The form keeps the page margin instead of touching the screen edge.
  const field = await page.getByLabel('Full name').boundingBox()
  expect(field!.x).toBeGreaterThanOrEqual(16)
  await page.getByLabel('Full name').nth(0).fill('Mobile Traveller')
  await page.getByRole('button', { name: /Confirm simulated payment/ }).click()

  await expect(page.getByRole('heading', { name: 'Your seats are reserved.' })).toBeVisible()
})

test('a first-time visitor can use the search assistant straight away', async ({ page }) => {
  await page.goto('/')
  await page
    .getByLabel('Describe your trip')
    .fill('AC sleeper from Hyderabad to Bengaluru tomorrow night under ₹1,200')
  await page.getByRole('button', { name: 'Review trip' }).click()
  await expect(page.getByText('Under ₹1,200', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Show buses' }).click()
  await expect(page.getByRole('heading', { name: /Hyderabad.*Bengaluru/ })).toBeVisible()
})

test('deep links load, and no page breaks the content security policy', async ({ page }) => {
  const problems: string[] = []
  // Listen for the browser's own event. Console wording varies, and a blocked
  // `eval` that the page catches is easy to miss there.
  await page.exposeFunction('reportViolation', (text: string) => problems.push(text))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const { reportViolation } = window as unknown as { reportViolation: (text: string) => void }
      reportViolation(`${event.violatedDirective} ${event.blockedURI} ${event.sourceFile}`)
    })
  })
  page.on('pageerror', (error) => problems.push(error.message))

  await page.goto('/search?source=Kochi&destination=Thiruvananthapuram')
  await expect(page.getByRole('link', { name: 'View seats' }).first()).toBeVisible()
  await page.goto('/search')
  await expect(page.getByRole('heading', { name: 'Where are you heading?' })).toBeVisible()
  await page.goto('/my-bookings')
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByLabel('Password')).toBeVisible()
  await expect(page).toHaveTitle('Log in · VoyageBus')
  await page.goto('/no-such-page')
  await expect(page.getByText('This stop isn’t on our route.')).toBeVisible()
  expect(problems).toEqual([])
})

test('a ticket can be cancelled with the keyboard, and an ended session asks to sign in', async ({
  page,
}) => {
  await browseToSeats(page, 'Kochi', 'Thiruvananthapuram')
  await page
    .getByRole('button', { name: /Seat .* available/ })
    .first()
    .click()
  await startDemoFromCheckout(page)
  await page.getByLabel('Full name').fill('Keyboard Traveller')
  await page.getByRole('button', { name: /Confirm simulated payment/ }).click()
  await page.getByRole('link', { name: 'Manage my booking' }).click()

  const opener = page.getByRole('button', { name: /Cancel ticket for seat/ })
  await opener.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(opener).toBeFocused()

  await opener.press('Enter')
  const confirm = page.getByRole('button', { name: 'Confirm cancellation' })
  await expect(confirm).toBeEnabled()
  await page.getByRole('button', { name: 'Keep ticket' }).focus()
  await page.keyboard.press('Tab')
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByText('CANCELLED', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: /^VB/ })).toBeFocused()
  await expect(page.getByText(/The ticket for seat .* is cancelled\./)).toBeAttached()

  await page.context().clearCookies()
  await page.reload()
  await expect(page).toHaveURL(/\/login/)
})

test('filters stay out of the way on a phone, and a new account can log out to the home page', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/search?source=hyd&destination=bangalore&maxPrice=1000')
  await expect(page.getByRole('heading', { name: 'Hyderabad → Bengaluru' })).toBeVisible()
  await expect(page.getByLabel('Max fare')).toBeHidden()
  await page.getByRole('button', { name: 'Filter and sort (1 active)' }).click()
  await expect(page.getByLabel('Max fare')).toBeVisible()

  // Registers instead of using a demo session, which is limited to 8 in 15 minutes.
  await page.goto('/my-bookings')
  await page.getByRole('link', { name: 'Create one' }).click()
  await page.getByLabel('Your name').fill('Asha Rao')
  await page.getByLabel('Email address').fill(`e2e-${crypto.randomUUID()}@example.com`)
  await page.getByLabel('Password').fill('test-only-password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(page.getByRole('heading', { name: 'No trips booked yet.' })).toBeVisible()
  await page.getByRole('button', { name: 'Log out' }).click()
  await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible()
  await expect(page).toHaveURL('/')
})
