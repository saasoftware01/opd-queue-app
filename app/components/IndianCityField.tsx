'use client';

import React, { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { loadIndianCities } from '@/lib/indian-cities';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';

interface IndianCityFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onSelect?: (value: string) => void;
  className: string;
  required?: boolean;
  placeholder?: string;
  showNoMatches?: boolean;
  clearable?: boolean;
}

export default function IndianCityField({
  id,
  value,
  onChange,
  onSelect,
  className,
  required = true,
  placeholder = 'Type a city or town name',
  showNoMatches = true,
  clearable = false,
}: IndianCityFieldProps) {
  const { t } = usePatientLocale();
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isFocused, setIsFocused] = useState(false);
  const [selectedCity, setSelectedCity] = useState<string | null>(null);
  const [cities, setCities] = useState<string[] | null>(null);
  const [isLoadingCities, setIsLoadingCities] = useState(false);
  const [cityLoadError, setCityLoadError] = useState(false);
  const listId = `${id}-indian-cities`;
  const normalizedQuery = value.trim().toLocaleLowerCase('en-IN');

  const requestCities = () => {
    if (cities || isLoadingCities) return;
    setIsLoadingCities(true);
    setCityLoadError(false);
    void loadIndianCities()
      .then((loadedCities) => {
        setCities(loadedCities);
      })
      .catch((error: unknown) => {
        console.error('Loading Indian city suggestions failed:', error);
        setCityLoadError(true);
      })
      .finally(() => {
        setIsLoadingCities(false);
      });
  };

  const suggestions = useMemo(() => {
    if (!normalizedQuery || !cities) return [];
    return cities
      .filter((city) => city.toLocaleLowerCase('en-IN').includes(normalizedQuery))
      .sort((first, second) => {
        const firstStartsWithQuery = first.toLocaleLowerCase('en-IN').startsWith(normalizedQuery);
        const secondStartsWithQuery = second.toLocaleLowerCase('en-IN').startsWith(normalizedQuery);
        return Number(secondStartsWithQuery) - Number(firstStartsWithQuery) || first.localeCompare(second);
      })
      .slice(0, 15);
  }, [cities, normalizedQuery]);

  const chooseCity = (city: string) => {
    onChange(city);
    onSelect?.(city);
    setSelectedCity(city);
    setActiveIndex(-1);
  };
  const showSuggestions = isFocused && Boolean(normalizedQuery) && selectedCity !== value;

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        required={required}
        autoComplete="off"
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showSuggestions}
        aria-controls={listId}
        aria-activedescendant={activeIndex >= 0 ? `${listId}-option-${activeIndex}` : undefined}
        onFocus={() => {
          setIsFocused(true);
          requestCities();
        }}
        onBlur={() => setIsFocused(false)}
        onChange={(event) => {
          onChange(event.target.value);
          setSelectedCity(null);
          setActiveIndex(-1);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && suggestions.length > 0) {
            event.preventDefault();
            setSelectedCity(null);
            setActiveIndex((index) => (index + 1) % suggestions.length);
          } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
            event.preventDefault();
            setSelectedCity(null);
            setActiveIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
          } else if (event.key === 'Enter' && activeIndex >= 0 && suggestions[activeIndex]) {
            event.preventDefault();
            chooseCity(suggestions[activeIndex]);
          } else if (event.key === 'Escape') {
            setIsFocused(false);
            setActiveIndex(-1);
          }
        }}
        placeholder={t(placeholder)}
        className={className}
      />
      {clearable && value && (
        <button
          type="button"
          aria-label={t('Clear city search')}
          title={t('Clear city search')}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            onChange('');
            setSelectedCity(null);
            setActiveIndex(-1);
          }}
          className="absolute inset-y-0 right-2 z-10 flex items-center justify-center rounded-full p-1 text-slate-400 transition hover:bg-slate-700/70 hover:text-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
      {showSuggestions && (
        isLoadingCities
        || cityLoadError
        || suggestions.length > 0
        || showNoMatches
      ) && (
        <ul
          id={listId}
          role="listbox"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-60 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl"
        >
          {isLoadingCities ? (
            <li role="status" className="px-3 py-2 text-sm text-slate-500">{t('Loading Indian cities...')}</li>
          ) : cityLoadError ? (
            <li role="alert" className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-rose-700">
              <span>{t('Unable to load city suggestions.')}</span>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={requestCities}
                className="font-semibold text-blue-700 hover:underline"
              >
                {t('Try again')}
              </button>
            </li>
          ) : suggestions.length > 0 ? suggestions.map((city, index) => (
            <li
              id={`${listId}-option-${index}`}
              key={city}
              role="option"
              aria-selected={index === activeIndex}
            >
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseCity(city)}
                className={`w-full rounded-lg px-3 py-2 text-left text-sm ${
                  index === activeIndex ? 'bg-blue-50 text-blue-800' : 'text-slate-800 hover:bg-slate-50'
                }`}
              >
                {city}
              </button>
            </li>
          )) : showNoMatches ? (
            <li className="px-3 py-2 text-sm text-slate-500">{t('No matching Indian city or town found.')}</li>
          ) : null}
        </ul>
      )}
    </div>
  );
}
