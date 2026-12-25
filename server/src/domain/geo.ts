/** Reference point per city, used when a user has not pinned an exact location. */
export const CITY_CENTRES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
export const CITIES = Object.keys(CITY_CENTRES);

const CITY_ALIASES: Record<string, string> = { bangalore: 'Bengaluru', bombay: 'Mumbai', madras: 'Chennai', 'new delhi': 'Delhi', poona: 'Pune' };
export function resolveCity(input: string): string | undefined {
  const key = input.trim().toLowerCase();
  return CITY_ALIASES[key] ?? CITIES.find((c) => c.toLowerCase() === key);
}

interface Point { lat: number; lng: number }

export function distanceKm(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const ROAD_FACTOR = 1.3; // roads are longer than straight lines
const RIDER_KMPH = 25;
export const travelMinutes = (a: Point, b: Point) => Math.ceil(((distanceKm(a, b) * ROAD_FACTOR) / RIDER_KMPH) * 60);
