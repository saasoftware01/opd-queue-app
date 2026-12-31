interface IndianCityIndex {
  cities: string[];
  canonicalCities: Map<string, string>;
  citiesByName: Map<string, Set<string>>;
}

let cityIndexPromise: Promise<IndianCityIndex> | null = null;

async function loadCityIndex(): Promise<IndianCityIndex> {
  if (!cityIndexPromise) {
    cityIndexPromise = import('./indian-cities-data.json').then(({ default: cities }) => {
      const canonicalCities = new Map(
        cities.map((city) => [city.toLocaleLowerCase('en-IN'), city])
      );
      const citiesByName = new Map<string, Set<string>>();

      cities.forEach((city) => {
        const cityName = city.slice(0, city.lastIndexOf(',')).trim().toLocaleLowerCase('en-IN');
        const matches = citiesByName.get(cityName) || new Set<string>();
        matches.add(city);
        citiesByName.set(cityName, matches);
      });

      return { cities, canonicalCities, citiesByName };
    });
  }

  try {
    return await cityIndexPromise;
  } catch (error) {
    cityIndexPromise = null;
    throw error;
  }
}

export async function loadIndianCities(): Promise<string[]> {
  return (await loadCityIndex()).cities;
}

export async function getCanonicalIndianCity(value: string): Promise<string | null> {
  const { canonicalCities, citiesByName } = await loadCityIndex();
  const normalizedValue = value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
  const exactMatch = canonicalCities.get(normalizedValue);
  if (exactMatch) return exactMatch;

  const namedMatches = citiesByName.get(normalizedValue);
  return namedMatches?.size === 1 ? [...namedMatches][0] : null;
}

export function matchesCanonicalIndianCity(storedCity: string, canonicalSelected: string): boolean {
  const normalizedStored = storedCity.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
  const normalizedSelected = canonicalSelected.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-IN');
  if (normalizedStored === normalizedSelected) return true;

  const selectedName = canonicalSelected
    .slice(0, canonicalSelected.lastIndexOf(','))
    .trim()
    .toLocaleLowerCase('en-IN');
  return !normalizedStored.includes(',') && normalizedStored === selectedName;
}
