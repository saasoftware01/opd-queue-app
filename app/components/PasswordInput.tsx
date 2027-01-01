'use client';

import { useState, type InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { usePatientLocale } from '@/lib/i18n/patient-i18n';

interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  toggleClassName?: string;
}

export default function PasswordInput({
  className = '',
  toggleClassName,
  disabled,
  ...inputProps
}: PasswordInputProps) {
  const { t } = usePatientLocale();
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <input
        {...inputProps}
        type={visible ? 'text' : 'password'}
        disabled={disabled}
        className={`${className} pr-10`}
      />
      <button
        type="button"
        aria-label={t(visible ? 'Hide password' : 'Show password')}
        aria-pressed={visible}
        title={t(visible ? 'Hide password' : 'Show password')}
        disabled={disabled}
        onClick={() => setVisible((current) => !current)}
        className={toggleClassName ?? 'absolute inset-y-0 right-0 inline-flex items-center px-3 text-slate-400 transition-colors hover:text-slate-600 disabled:cursor-not-allowed disabled:opacity-50'}
      >
        {visible ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}
