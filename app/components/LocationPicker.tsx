'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, LoaderCircle, MapPin, Navigation } from 'lucide-react';
import IndianCityField from '@/app/components/IndianCityField';
import { getBrowserLocation, type BrowserLocation } from '@/lib/browser-geolocation';
import { getCanonicalIndianCity } from '@/lib/indian-cities';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';

export interface LocationSelection {
  city: string | null;
  coordinates: Pick<BrowserLocation, 'latitude' | 'longitude'> | null;
}

interface KnownClinicLocation {
  city: string;
  latitude: number | null;
  longitude: number | null;
}

interface LocationPickerProps {
  knownLocations: KnownClinicLocation[];
  isTrackingTicketView: boolean;
  onSelectionChange: (selection: LocationSelection) => void;
}

const STORAGE_KEY = 'opd-doctor-directory-location';

function isValidCoordinates(value: unknown): value is LocationSelection['coordinates'] {
  if (typeof value !== 'object' || value === null) return false;
  const coordinates = value as Record<string, unknown>;
  return typeof coordinates.latitude === 'number'
    && Number.isFinite(coordinates.latitude)
    && coordinates.latitude >= -90
    && coordinates.latitude <= 90
    && typeof coordinates.longitude === 'number'
    && Number.isFinite(coordinates.longitude)
    && coordinates.longitude >= -180
    && coordinates.longitude <= 180;
}

function distanceInMeters(
  firstLatitude: number,
  firstLongitude: number,
  secondLatitude: number,
  secondLongitude: number
): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDifference = toRadians(secondLatitude - firstLatitude);
  const longitudeDifference = toRadians(secondLongitude - firstLongitude);
  const haversine = Math.sin(latitudeDifference / 2) ** 2
    + Math.cos(toRadians(firstLatitude))
    * Math.cos(toRadians(secondLatitude))
    * Math.sin(longitudeDifference / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

function cityLabel(city: string | null, allCitiesLabel: string): string {
  if (!city) return allCitiesLabel;
  const separator = city.lastIndexOf(',');
  return separator > 0 ? city.slice(0, separator).trim() : city;
}

export default function LocationPicker({
  knownLocations,
  isTrackingTicketView,
  onSelectionChange,
}: LocationPickerProps) {
  const { t } = usePatientLocale();
  const [selection, setSelection] = useState<LocationSelection>({ city: null, coordinates: null });
  const [isOpen, setIsOpen] = useState(false);
  const [isDetecting, setIsDetecting] = useState(false);
  const [cityQuery, setCityQuery] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [showManualLocationHint, setShowManualLocationHint] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isTrackingTicketView) return;
    let isActive = true;
    try {
      const storedValue = localStorage.getItem(STORAGE_KEY);
      if (storedValue) {
        const parsed: unknown = JSON.parse(storedValue);
        if (
          typeof parsed === 'object'
          && parsed !== null
          && typeof (parsed as Record<string, unknown>).city === 'string'
        ) {
          const record = parsed as Record<string, unknown>;
          void getCanonicalIndianCity(record.city as string).then((canonicalCity) => {
            if (!isActive || !canonicalCity) return;
            const restoredSelection: LocationSelection = {
              city: canonicalCity,
              coordinates: isValidCoordinates(record.coordinates) ? record.coordinates : null,
            };
            setSelection(restoredSelection);
            onSelectionChange(restoredSelection);
          }).catch((error: unknown) => {
            console.error('Restoring the saved doctor directory location failed:', error);
          });
        }
      }
    } catch (error) {
      console.error('Reading the saved doctor directory location failed:', error);
    }

    return () => {
      isActive = false;
    };
  }, [isTrackingTicketView, onSelectionChange]);

  useEffect(() => {
    if (!isOpen || isTrackingTicketView) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setIsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, isTrackingTicketView]);

  const commitSelection = (nextSelection: LocationSelection): boolean => {
    setSelection(nextSelection);
    setErrorMessage('');
    setShowManualLocationHint(false);
    onSelectionChange(nextSelection);
    try {
      if (nextSelection.city) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nextSelection));
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
      return true;
    } catch (error) {
      console.error('Saving the doctor directory location failed:', error);
      setErrorMessage('Could not save your location preference in this browser.');
      return false;
    }
  };

  const detectLocation = async () => {
    setIsDetecting(true);
    setErrorMessage('');
    setShowManualLocationHint(false);
    try {
      const coordinates = await getBrowserLocation();
      const nearestLocation = knownLocations.reduce<{ location: KnownClinicLocation; distance: number } | null>((nearest, location) => {
        if (
          !location.city
          || typeof location.latitude !== 'number'
          || !Number.isFinite(location.latitude)
          || typeof location.longitude !== 'number'
          || !Number.isFinite(location.longitude)
        ) return nearest;
        const currentDistance = distanceInMeters(
          coordinates.latitude,
          coordinates.longitude,
          location.latitude,
          location.longitude
        );
        return !nearest || currentDistance < nearest.distance
          ? { location, distance: currentDistance }
          : nearest;
      }, null);

      if (!nearestLocation) {
        setErrorMessage('We could not match your location to a clinic city. Choose a city manually.');
        return;
      }

      const city = await getCanonicalIndianCity(nearestLocation.location.city);
      if (!city) {
        setErrorMessage('We could not match your location to an Indian city. Choose a city manually.');
        return;
      }
      const saved = commitSelection({
        city,
        coordinates: { latitude: coordinates.latitude, longitude: coordinates.longitude },
      });
      setCityQuery('');
      if (saved) setIsOpen(false);
    } catch (error) {
      console.error('Detecting the patient location failed:', error);
      const message = error instanceof Error ? error.message : 'Could not detect your location. Please try again.';
      setErrorMessage(message);
      setShowManualLocationHint(true);
    } finally {
      setIsDetecting(false);
    }
  };

  const chooseCity = async (value: string) => {
    setShowManualLocationHint(false);
    try {
      const city = await getCanonicalIndianCity(value);
      if (!city) {
        setErrorMessage('Choose a city from the suggestions.');
        return;
      }
      const saved = commitSelection({ city, coordinates: null });
      setCityQuery('');
      if (saved) setIsOpen(false);
    } catch (error) {
      console.error('Resolving the selected doctor directory city failed:', error);
      setErrorMessage('Unable to verify that city right now. Please try again.');
    }
  };

  if (isTrackingTicketView) return null;

  return (
    <div ref={rootRef} className="relative w-full shrink-0 sm:w-56">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls="doctor-directory-location-menu"
        onClick={() => {
          setIsOpen((open) => !open);
          setErrorMessage('');
          setShowManualLocationHint(false);
        }}
        className="flex min-h-12 w-full items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 text-left text-sm text-slate-900 shadow-sm transition hover:border-slate-300 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <MapPin className="h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate font-medium">{cityLabel(selection.city, t('All cities'))}</span>
        <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {isOpen && (
        <div
          id="doctor-directory-location-menu"
          className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[calc(100vw_-_2rem)] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl"
        >
          <button
            type="button"
            onClick={() => void detectLocation()}
            disabled={isDetecting}
            className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-sm font-semibold text-slate-800 transition hover:bg-blue-50 disabled:cursor-wait disabled:opacity-60"
          >
            {isDetecting
              ? <LoaderCircle className="h-4 w-4 shrink-0 animate-spin text-blue-600" aria-hidden="true" />
              : <Navigation className="h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />}
            <span>{isDetecting ? t('Detecting your location...') : t('Detect current location (Using GPS)')}</span>
          </button>

          {errorMessage && (
            <p role="alert" className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-xs leading-5 text-rose-700">
              {t(errorMessage)}{showManualLocationHint && ` ${t('You can still pick a city manually below.')}`}
            </p>
          )}

          <div className="my-2 border-t border-slate-100" />
          <label htmlFor="doctor-directory-city-picker" className="mb-1.5 block px-1 text-xs font-semibold text-slate-500">
            {t('Choose a city')}
          </label>
          <IndianCityField
            id="doctor-directory-city-picker"
            required={false}
            value={cityQuery}
            onChange={setCityQuery}
            onSelect={(city) => void chooseCity(city)}
            placeholder={t('Search Indian cities...')}
            showNoMatches
            className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-hidden focus:ring-2 focus:ring-blue-100"
          />

          <button
            type="button"
            onClick={() => {
              const saved = commitSelection({ city: null, coordinates: null });
              setCityQuery('');
              if (saved) setIsOpen(false);
            }}
            className="mt-2 w-full rounded-xl px-3 py-2.5 text-left text-sm font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
          >
            {t('Clear / All cities')}
          </button>
        </div>
      )}
    </div>
  );
}
