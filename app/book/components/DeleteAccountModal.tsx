'use client';

import { Trash2 } from 'lucide-react';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';

interface DeleteAccountModalProps {
  open: boolean;
  loading: boolean;
  errorMessage: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function DeleteAccountModal({
  open,
  loading,
  errorMessage,
  onCancel,
  onConfirm,
}: DeleteAccountModalProps) {
  const { t } = usePatientLocale();
  if (!open) return null;

  return (
    <div className="booking-modal-backdrop fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="patient-delete-confirmation-title"
        className="booking-bottom-sheet w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="flex flex-col items-center text-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
            <Trash2 className="h-5 w-5" />
          </div>
          <div className="mt-4">
            <h3 id="patient-delete-confirmation-title" className="text-base font-bold text-slate-900">
              {t('Schedule account deletion?')}
            </h3>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              {t('Your account will be scheduled for permanent deletion in 30 days. Sign in or verify your mobile by WhatsApp before then to restore it. You cannot request deletion while you have a waiting or in-consultation token.')}
            </p>
          </div>
        </div>
        {errorMessage && (
          <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
            {t(errorMessage)}
          </p>
        )}
        <div className="mt-6 flex justify-center gap-3">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('Keep account')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className="cursor-pointer rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t(loading ? 'Scheduling...' : 'Schedule deletion')}
          </button>
        </div>
      </div>
    </div>
  );
}
