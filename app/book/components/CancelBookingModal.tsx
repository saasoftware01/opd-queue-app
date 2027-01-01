'use client';

import { CheckCircle2, XCircle } from 'lucide-react';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';

interface CancelBookingModalProps {
  open: boolean;
  succeeded: boolean;
  loading: boolean;
  errorMessage: string;
  maxBookingsPerDay: number | null;
  onClose: () => void;
  onConfirm: () => void;
}

export default function CancelBookingModal({
  open,
  succeeded,
  loading,
  errorMessage,
  maxBookingsPerDay,
  onClose,
  onConfirm,
}: CancelBookingModalProps) {
  const { t } = usePatientLocale();
  if (!open) return null;

  return (
    <div className="booking-modal-backdrop fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cancel-booking-confirmation-title"
        className="booking-bottom-sheet w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
      >
        <div className="flex flex-col items-center text-center">
          <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${
            succeeded ? 'bg-emerald-50 text-emerald-600' : 'bg-blue-50 text-blue-600'
          }`}>
            {succeeded ? <CheckCircle2 className="h-5 w-5" /> : <XCircle className="h-5 w-5" />}
          </div>
          <div className="mt-4">
            <h3 id="cancel-booking-confirmation-title" className="text-base font-bold text-slate-900">
              {t(succeeded ? 'Token cancelled' : 'Cancel this booking?')}
            </h3>
            <p className="mt-2 text-xs leading-5 text-slate-500">
              {succeeded
                ? t('Your consultation token has been cancelled successfully.')
                : t(
                  'Are you sure? Cancelled bookings still count toward {limit} (and convenience fees are non-refundable).',
                  {
                    limit: maxBookingsPerDay === null
                      ? t('the daily online booking limit')
                      : t('your limit of {count} online bookings per day', { count: maxBookingsPerDay }),
                  }
                )}
            </p>
          </div>
        </div>
        {errorMessage && (
          <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
            {t(errorMessage)}
          </p>
        )}
        <div className="mt-6 flex justify-center gap-3">
          {succeeded ? (
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl bg-blue-600 px-5 py-2.5 text-xs font-bold text-white shadow-md hover:bg-blue-700"
            >
              {t('Done')}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                className="cursor-pointer rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('Keep Booking')}
              </button>
              <button
                type="button"
                onClick={onConfirm}
                disabled={loading}
                className="cursor-pointer rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-bold text-white shadow-md hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t(loading ? 'Cancelling...' : 'Yes, Cancel Booking')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
