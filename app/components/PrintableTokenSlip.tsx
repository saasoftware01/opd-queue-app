import type { ReactNode } from 'react';
import { formatOpdTime } from '@/lib/opd-schedule';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';
import {
  formatPatientRoomLabel,
  translatePatientScheduleText,
  translatePatientShiftName,
} from '@/lib/i18n/patient-messages';

export type PrintableReceiptDetails =
  | { kind: 'free' }
  | {
      kind: 'paid';
      invoice_no: string;
      razorpay_payment_id: string;
      amount_paid: number;
      paid_at: string;
    };

interface PrintableTokenSlipProps {
  bookingId: string;
  tokenCode: string;
  clinicName: string;
  doctorName: string;
  roomNumber: string;
  slotName: string;
  startTime: string;
  endTime: string;
  visitDate: string;
  patientName: string;
  phone: string;
  payment: PrintableReceiptDetails | null;
  isSharedView: boolean;
  printedAt: string;
  isPreview?: boolean;
  isPrintActive?: boolean;
  cancellationFreeTokenCredited?: boolean;
  originalAmountPaid?: number | null;
  originalInvoiceNo?: string | null;
  originalPaymentId?: string | null;
  originalPaidAt?: string | null;
  isCancelled?: boolean;
}

function formatVisitDate(value: string, locale: 'en' | 'hi') {
  const date = new Date(`${value}T12:00:00+05:30`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(locale === 'hi' ? 'hi-IN' : 'en-IN', { dateStyle: 'long', timeZone: 'Asia/Kolkata' });
}

function formatTimestamp(value: string, locale: 'en' | 'hi') {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(locale === 'hi' ? 'hi-IN' : 'en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata',
      });
}

function formatCurrency(value: number, locale: 'en' | 'hi') {
  return new Intl.NumberFormat(locale === 'hi' ? 'hi-IN' : 'en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 2,
  }).format(value);
}

function maskPhone(value: string) {
  const digits = value.replace(/\D/g, '');
  return digits.length >= 4 ? `******${digits.slice(-4)}` : '';
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-slate-300 py-2.5 last:border-b-0">
      <dt className="text-sm font-medium text-slate-700">{label}</dt>
      <dd className="max-w-[65%] break-words text-right text-sm font-semibold text-black">{children}</dd>
    </div>
  );
}

export default function PrintableTokenSlip({
  bookingId,
  tokenCode,
  clinicName,
  doctorName,
  roomNumber,
  slotName,
  startTime,
  endTime,
  visitDate,
  patientName,
  phone,
  payment,
  isSharedView,
  printedAt,
  isPreview = false,
  isPrintActive = true,
  cancellationFreeTokenCredited = false,
  originalAmountPaid = 0,
  originalInvoiceNo = null,
  originalPaymentId = null,
  originalPaidAt = null,
  isCancelled = false,
}: PrintableTokenSlipProps) {
  const { locale, t } = usePatientLocale();
  const paidReceipt = payment?.kind === 'paid' ? payment : null;
  const invoiceNo = paidReceipt?.invoice_no || originalInvoiceNo || '';
  const paymentId = paidReceipt?.razorpay_payment_id || originalPaymentId || '';
  const amountPaid = paidReceipt?.amount_paid ?? originalAmountPaid ?? 0;
  const paidAt = paidReceipt?.paid_at || originalPaidAt || '';
  const isPaid = Boolean(invoiceNo || paymentId || amountPaid > 0);
  const shortBookingId = bookingId.slice(0, 8).toUpperCase();
  const printedDoctorName = doctorName.replace(/\s+\(\d+\)\s*$/, '');
  const shiftTimes = [startTime, endTime]
    .filter(Boolean)
    .map((time) => translatePatientScheduleText(locale, formatOpdTime(time.slice(0, 5))))
    .join(' - ');
  const visitShift = [
    translatePatientShiftName(locale, slotName),
    shiftTimes,
  ].filter(Boolean).join(' | ');
  const roomLabel = roomNumber
    ? ` (${formatPatientRoomLabel(locale, roomNumber)})`
    : '';

  return (
    <section
      id={isPreview ? 'history-printable-token-slip' : 'printable-token-slip'}
      data-print-active={isPrintActive ? 'true' : 'false'}
      className={`printable-token-slip ${isPreview ? 'block' : 'hidden'} print:block print:shadow-none`}
    >
      <article className="mx-auto w-full max-w-[185mm] border border-slate-400 bg-white p-8 text-black shadow-none print:shadow-none">
        <header className="border-b-2 border-slate-900 pb-5 text-center">
          <p className="text-2xl font-black tracking-tight text-black">MediQueue</p>
          <h1 className="mt-2 text-lg font-bold text-black">
            {isPaid ? t('Payment Receipt / Invoice') : t('Token Slip / Booking Confirmation')}
          </h1>
          <div className="mt-4 flex flex-wrap justify-center gap-x-8 gap-y-1 text-sm text-black">
            <p><span className="font-semibold">{t('Booking ID:')}</span> {shortBookingId}</p>
            <p><span className="font-semibold">{t('Token No:')}</span> {tokenCode}</p>
          </div>
        </header>

        <section className="mt-6">
          <h2 className="mb-2 text-xs font-bold uppercase tracking-[0.14em] text-slate-700">{t('Visit Details')}</h2>
          <dl className="border-y border-slate-300">
            <Detail label={t('Clinic')}>{clinicName}</Detail>
            <Detail label={t('Doctor')}>{printedDoctorName}{roomLabel}</Detail>
            <Detail label={t('Shift')}>{visitShift || t('OPD')}</Detail>
            <Detail label={t('Visit Date')}>{formatVisitDate(visitDate, locale)}</Detail>
            <Detail label={t('Patient')}>{patientName}</Detail>
            {maskPhone(phone) && <Detail label={t('Phone')}>{maskPhone(phone)}</Detail>}
          </dl>
        </section>

        <section className="mt-6 border border-slate-400 p-4">
          <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-slate-700">{t('Payment Status')}</h2>
          {isPaid ? (
            <dl className="mt-2">
              <Detail label={t('Status')}>{t(isCancelled ? 'PAID (CANCELLED)' : 'PAID')}</Detail>
              {invoiceNo && <Detail label={t('Invoice No')}>{invoiceNo}</Detail>}
              {paymentId && <Detail label={t('Payment ID')}>{paymentId}</Detail>}
              <Detail label={t('Amount Paid')}>{formatCurrency(amountPaid, locale)}</Detail>
              {paidAt && <Detail label={t('Paid At')}>{formatTimestamp(paidAt, locale)}</Detail>}
              {cancellationFreeTokenCredited && (
                <Detail label={t('Wallet Credit')}>{t('1 Free Token Credited')}</Detail>
              )}
            </dl>
          ) : isSharedView ? (
            <p className="mt-2 text-sm font-semibold text-black">
              {t('Payment details are available to the booking account.')}
            </p>
          ) : (
            <dl className="mt-2">
              <Detail label={t('Status')}>{t(isCancelled ? 'CANCELLED' : 'FREE TOKEN')}</Detail>
              <Detail label={t('Amount Paid')}>₹0</Detail>
            </dl>
          )}
        </section>

        <footer className="mt-8 border-t border-slate-400 pt-4 text-xs leading-5 text-slate-800">
          <p>
            {t('Note: No cash refunds. Cancelling a paid token credits 1 free token to your wallet. Cancelling a free token does not restore quota.')}
          </p>
          <p className="mt-2 font-medium">
            {t('Printed:')} <time dateTime={printedAt || undefined}>
              {printedAt ? formatTimestamp(printedAt, locale) : '—'}
            </time>
          </p>
        </footer>
      </article>
    </section>
  );
}
