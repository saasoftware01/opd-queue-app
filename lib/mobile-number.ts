export const MOBILE_NUMBER_ERROR_MESSAGE = 'Please enter a valid 10-digit mobile number.';

export function sanitizeMobileNumberInput(value: string): string {
  return value.replace(/\D/g, '').slice(0, 10);
}

export function normalizeStoredMobileNumber(value: string): string {
  const digits = value.replace(/\D/g, '');
  const nationalDigits = digits.length === 12 && digits.startsWith('91')
    ? digits.slice(2)
    : digits;
  return nationalDigits.slice(0, 10);
}

export function limitMobileIdentifierDigits(value: string): string {
  if (!/^[+\d\s()-]*$/.test(value)) return value;

  let digitCount = 0;
  return value.replace(/\d/g, (digit) => {
    digitCount += 1;
    return digitCount <= 10 ? digit : '';
  });
}

export function isValidIndianMobileNumber(value: string): boolean {
  return /^[6-9]\d{9}$/.test(value);
}
