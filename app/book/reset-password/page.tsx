'use client';

import ResetPasswordForm from '@/app/admin/reset-password/ResetPasswordForm';
import { PatientLocaleProvider } from '@/lib/i18n/patient-i18n';

export default function PatientResetPasswordPage() {
  return (
    <PatientLocaleProvider>
      <ResetPasswordForm patientMode />
    </PatientLocaleProvider>
  );
}
