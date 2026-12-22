export const DEFAULT_SELF_SERVICE_BOOKINGS_PER_DAY = 2;
export const MIN_SELF_SERVICE_BOOKINGS_PER_DAY = 1;
export const MAX_SELF_SERVICE_BOOKINGS_PER_DAY = 50;

export function getSelfServiceDailyLimitMessage(maxBookingsPerDay: number) {
  return `Daily online booking limit reached (maximum ${maxBookingsPerDay} bookings per day). Please visit or call the clinic reception desk for additional bookings.`;
}

export const DUPLICATE_ACTIVE_SHIFT_BOOKING_MESSAGE =
  "You already have an active token for this doctor's shift.";

export const PATIENT_CANCELLATION_CUTOFF_MINUTES = 60;

export const PATIENT_CANCELLATION_CUTOFF_MESSAGE =
  'Online cancellation closes 60 minutes before the shift starts. Please contact the clinic reception.';
