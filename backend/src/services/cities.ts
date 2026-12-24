export const cities = [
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

/** Every lower-case spelling travellers use, mapped to the stored city name. */
export const cityNames = new Map([
  ...cities.map((city) => [city.toLowerCase(), city] as const),
  ...Object.entries(aliases),
])
