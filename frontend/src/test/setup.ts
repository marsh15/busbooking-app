import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(cleanup)
// The 1s default is too short for a cold first render on a busy machine.
configure({ asyncUtilTimeout: 5_000 })

// jsdom has no modal dialogs. This covers open and close only; focus trapping
// and Escape are the browser's own behaviour, checked in the e2e suite.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true
}
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false
  this.dispatchEvent(new Event('close'))
}
