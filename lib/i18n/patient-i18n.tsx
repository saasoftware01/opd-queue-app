'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  isPatientLocale,
  translatePatientMessage,
  type PatientLocale,
  type PatientMessageValues,
} from '@/lib/i18n/patient-messages';

export const PATIENT_LOCALE_STORAGE_KEY = 'mediqueue-patient-locale';
export const PATIENT_LOCALE_CHANGE_EVENT = 'mediqueue-patient-locale-change';

interface PatientLocaleContextValue {
  locale: PatientLocale;
  setLocale: (locale: PatientLocale) => void;
  t: (message: string, values?: PatientMessageValues) => string;
}

const PatientLocaleContext = createContext<PatientLocaleContextValue>({
  locale: 'en',
  setLocale: () => {},
  t: (message, values) => translatePatientMessage('en', message, values),
});

export function PatientLocaleProvider({
  children,
  fallback = null,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  const [locale, setLocaleState] = useState<PatientLocale>('en');
  const [localeReady, setLocaleReady] = useState(false);

  useEffect(() => {
    const restoreLocale = () => {
      try {
        const savedLocale = window.localStorage.getItem(PATIENT_LOCALE_STORAGE_KEY);
        setLocaleState(isPatientLocale(savedLocale) ? savedLocale : 'en');
      } catch (error) {
        console.error('Could not restore the patient portal language preference:', error);
        setLocaleState('en');
      }
      setLocaleReady(true);
    };

    restoreLocale();
    window.addEventListener('storage', restoreLocale);
    return () => {
      window.removeEventListener('storage', restoreLocale);
    };
  }, []);

  useEffect(() => {
    const previousLanguage = document.documentElement.lang;
    document.documentElement.lang = locale;
    return () => {
      document.documentElement.lang = previousLanguage;
    };
  }, [locale]);

  const setLocale = useCallback((nextLocale: PatientLocale) => {
    try {
      window.localStorage.setItem(PATIENT_LOCALE_STORAGE_KEY, nextLocale);
    } catch (error) {
      console.error('Could not save the patient portal language preference:', error);
    }
    setLocaleState(nextLocale);
    window.dispatchEvent(new CustomEvent(PATIENT_LOCALE_CHANGE_EVENT, { detail: nextLocale }));
  }, []);

  const t = useCallback(
    (message: string, values?: PatientMessageValues) => translatePatientMessage(locale, message, values),
    [locale]
  );
  const contextValue = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);

  return (
    <PatientLocaleContext.Provider value={contextValue}>
      {localeReady ? children : fallback}
    </PatientLocaleContext.Provider>
  );
}

export function usePatientLocale(): PatientLocaleContextValue {
  return useContext(PatientLocaleContext);
}

export function PatientLanguageToggle() {
  const { locale, setLocale, t } = usePatientLocale();

  return (
    <div
      role="group"
      aria-label={t('Patient portal language')}
      className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-full border border-slate-600 bg-slate-900 p-1 text-[10px] font-bold text-white"
    >
      <button
        type="button"
        aria-label={t('Choose English')}
        aria-pressed={locale === 'en'}
        onClick={() => setLocale('en')}
        className={`rounded-full px-2 py-1 transition-colors ${
          locale === 'en' ? 'bg-white text-slate-900' : 'text-slate-300 hover:bg-slate-800'
        }`}
      >
        EN
      </button>
      <span aria-hidden="true" className="text-slate-500">|</span>
      <button
        type="button"
        aria-label={t('Choose Hindi')}
        aria-pressed={locale === 'hi'}
        onClick={() => setLocale('hi')}
        className={`rounded-full px-2 py-1 transition-colors ${
          locale === 'hi' ? 'bg-white text-slate-900' : 'text-slate-300 hover:bg-slate-800'
        }`}
      >
        हिं
      </button>
    </div>
  );
}
