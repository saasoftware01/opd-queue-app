'use client';

import AdminResetPasswordPage from '@/app/admin/reset-password/page';
import { PatientLocaleProvider } from '@/lib/i18n/patient-i18n';

export default function PatientResetPasswordPage() {
  return (
    <PatientLocaleProvider>
      <AdminResetPasswordPage patientMode />
    </PatientLocaleProvider>
  );
}
