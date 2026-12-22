# VoyageBus frontend

The VoyageBus client is a React 19/Vite single-page application. URL search parameters own shareable trip filters, TanStack Query owns remote state, React Hook Form and Zod own form validation, and Zustand holds only the seats picked for the current trip. The signed-in user lives in the query cache (`src/lib/session.ts`); a 401 from any request signs the traveller out.

## Commands

```bash
npm ci
npm run dev
npm test
npm run lint
npm run format:check
npm run build
npm run test:e2e
```

Set `VITE_API_BASE_URL=/api` for the same-origin local and deployed configuration.

## UI structure

- `src/pages/Home.tsx` — manual and natural-language trip discovery
- `src/pages/Search.tsx` — URL-backed filters, pagination, and result states
- `src/pages/BusDetails.tsx` — authoritative trip detail and accessible seat selection
- `src/pages/Checkout.tsx` — acquire a hold, enter travellers, pay, and recover
- `src/pages/Bookings.tsx` — confirmation, history, and cancellation in a native modal dialog
- `src/components/Layout.tsx` — responsive navigation, skip link, and footer
- `src/lib/api.ts` — HTTP client; adds the CSRF token to every mutation

The frontend treats displayed availability as advisory. Booking success always comes from the API transaction.
