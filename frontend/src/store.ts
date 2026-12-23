import { create } from 'zustand'

/** Seats picked on the map, before the server holds them. Everything else lives in the query cache. */
interface SelectionState {
  tripId: string | null
  seats: string[]
  select: (tripId: string, seats: string[]) => void
  clear: () => void
}

export const useSelection = create<SelectionState>((set) => ({
  tripId: null,
  seats: [],
  select: (tripId, seats) => set({ tripId, seats }),
  clear: () => set({ tripId: null, seats: [] }),
}))

const noSeats: string[] = []
export const useSelectedSeats = (tripId: string) =>
  useSelection((state) => (state.tripId === tripId ? state.seats : noSeats))
