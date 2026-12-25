import { CITY_CENTRES } from '../domain/geo.ts';

export type Sky = 'rain' | 'hot' | 'cold' | 'mild';
export interface Weather { sky: Sky; temperature: number; words: string }

const KEEP_MS = 15 * 60_000;
const cache = new Map<string, { at: number; weather: Weather | null }>();

/** WMO weather codes, as Open-Meteo sends them. */
function read(code: number, feels: number, temperature: number): Weather {
  const wet = (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;
  const words = code >= 95 ? 'thunderstorm' : wet ? 'raining' : code === 45 || code === 48 ? 'foggy' : code >= 3 ? 'cloudy' : 'clear';
  return { sky: wet ? 'rain' : feels >= 33 ? 'hot' : feels <= 20 ? 'cold' : 'mild', temperature: Math.round(temperature), words };
}

/**
 * Weather at the city's centre, from Open-Meteo (free, no key). The user's own address is never sent.
 * No answer within two seconds means suggestions simply go without it.
 * TWIGGY_WEATHER fixes it for tests and demos: "raining,24", "clear,38" or "off".
 */
export async function cityWeather(city: string): Promise<Weather | null> {
  const fixed = process.env.TWIGGY_WEATHER;
  if (fixed) {
    const [words, degrees] = fixed.split(',');
    if (words === 'off') return null;
    return read(words === 'raining' ? 61 : words === 'cloudy' ? 3 : 0, Number(degrees), Number(degrees));
  }
  const kept = cache.get(city);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.weather;
  let weather: Weather | null = null;
  try {
    const { lat, lng } = CITY_CENTRES[city]!;
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,apparent_temperature,weather_code`, { signal: AbortSignal.timeout(2000) });
    const now = ((await res.json()) as any).current;
    if (res.ok && Number.isFinite(now?.temperature_2m)) weather = read(now.weather_code, now.apparent_temperature, now.temperature_2m);
  } catch { /* offline or slow: suggestions work without it */ }
  // A failure is kept for a minute only, so one bad moment does not cost the next quarter of an hour.
  cache.set(city, { at: weather ? Date.now() : Date.now() - KEEP_MS + 60_000, weather });
  return weather;
}
