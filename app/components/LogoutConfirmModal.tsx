'use client';

import { useId } from 'react';
import { LoaderCircle, LogOut } from 'lucide-react';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';
import {
  translatePatientMessage,
  type PatientLocale,
} from '@/lib/i18n/patient-messages';

interface LogoutConfirmModalProps {
  open: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
  loading?: boolean;
  errorMessage?: string;
  rootBackGuard?: boolean;
  locale?: PatientLocale;
}

export default function LogoutConfirmModal({
  open,
  onCancel,
  onConfirm,
  loading = false,
  errorMessage = '',
  rootBackGuard = false,
  locale,
}: LogoutConfirmModalProps) {
  const { locale: contextLocale, t: contextTranslate } = usePatientLocale();
  const t = locale
    ? (message: string) => translatePatientMessage(locale, message)
    : contextTranslate;
  const activeLocale = locale ?? contextLocale;
  const titleId = useId();

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-logout-confirmation="true"
        data-root-back-logout={rootBackGuard ? 'true' : undefined}
        className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="flex flex-col items-center text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
            <LogOut className="h-5 w-5" />
          </div>
          <div className="mt-4">
            <h2 id={titleId} className="text-base font-bold text-slate-900">
              {t('Ready to sign out?')}
            </h2>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              {t('You can sign back in anytime to manage your bookings and profile.')}
            </p>
          </div>
        </div>
        {errorMessage && (
          <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
            {activeLocale === 'hi' ? translatePatientMessage(activeLocale, errorMessage) : errorMessage}
          </p>
        )}
        <div className="mt-6 flex justify-center gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('Cancel')}
          </button>
          <button
            type="button"
            onClick={() => void onConfirm()}
            disabled={loading}
            className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {loading && <LoaderCircle className="h-4 w-4 animate-spin" />}
            {t('Yes, Log Out')}
          </button>
        </div>
      </section>
    </div>
  );
}
