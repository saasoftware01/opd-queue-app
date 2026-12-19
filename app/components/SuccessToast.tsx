'use client';

import { useEffect, useRef } from 'react';
import { CheckCircle2, X } from 'lucide-react';

interface SuccessToastProps {
  message: string;
  onDismiss: () => void;
}

export default function SuccessToast({ message, onDismiss }: SuccessToastProps) {
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!message) return;

    const timeout = window.setTimeout(() => onDismissRef.current(), 5000);
    return () => window.clearTimeout(timeout);
  }, [message]);

  if (!message) return null;

  return (
    <div
      className="pointer-events-none fixed z-[120] box-border px-4"
      style={{
        top: 'calc(env(safe-area-inset-top, 0px) + 1rem)',
        right: 'calc(env(safe-area-inset-right, 0px) + 1rem)',
        width: 'min(36rem, calc(100vw - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px) - 2rem))',
      }}
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-auto flex w-full max-w-xl items-start gap-3 rounded-2xl border border-emerald-200 bg-white px-4 py-3.5 text-sm font-semibold text-emerald-800 shadow-xl"
      >
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
        <p className="min-w-0 flex-1 break-words">{message}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss success message"
          className="shrink-0 rounded-lg p-1 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
