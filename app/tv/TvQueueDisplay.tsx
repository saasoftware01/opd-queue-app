'use client';

import { useCallback, useEffect, useState } from 'react';
import { Maximize, RefreshCw } from 'lucide-react';

const clinicDateFormatter = new Intl.DateTimeFormat('en-IN', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

interface TvQueue {
  clinicName: string;
  doctorName: string;
  roomNumber: string;
  clinicDate: string;
  shiftName: string;
  currentToken: string | null;
  waitingCount: number;
  waitingTokens: string[];
}

interface TvQueueDisplayProps {
  doctorId: string;
  slotId: string;
}

export default function TvQueueDisplay({ doctorId, slotId }: TvQueueDisplayProps) {
  const [queue, setQueue] = useState<TvQueue | null>(null);
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(true);

  const refreshQueue = useCallback(async (signal?: AbortSignal) => {
    if (!doctorId || !slotId) {
      setError('Open this screen from Reception and select a doctor shift.');
      setIsLoading(false);
      return;
    }

    try {
      const params = new URLSearchParams({ doctor_id: doctorId, slot_id: slotId });
      const response = await fetch(`/api/public/tv-queue?${params.toString()}`, {
        cache: 'no-store',
        signal,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Unable to load the queue.');
      setQueue(result as TvQueue);
      setError('');
    } catch (caughtError: unknown) {
      if (caughtError instanceof Error && caughtError.name === 'AbortError') return;
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load the queue.');
    } finally {
      setIsLoading(false);
    }
  }, [doctorId, slotId]);

  useEffect(() => {
    const controller = new AbortController();
    const initialRefresh = window.setTimeout(() => void refreshQueue(controller.signal), 0);
    const interval = window.setInterval(() => void refreshQueue(), 5000);

    return () => {
      window.clearTimeout(initialRefresh);
      controller.abort();
      window.clearInterval(interval);
    };
  }, [refreshQueue]);

  const enterFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      setError('Fullscreen is not available in this browser.');
    }
  };

  return (
    <main className="min-h-screen bg-slate-950 px-6 py-6 text-white sm:px-10 sm:py-8">
      <header className="mx-auto flex max-w-7xl items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <p className="text-sm font-bold uppercase tracking-[0.2em] text-cyan-400">
            {queue?.clinicName || 'OPD Queue'}
          </p>
          <h1 className="mt-1 text-xl font-bold sm:text-2xl">
            {queue ? `${queue.doctorName} · Room ${queue.roomNumber}` : 'Live Token Display'}
          </h1>
          {queue && (
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-semibold text-slate-200">
                {clinicDateFormatter.format(new Date(`${queue.clinicDate}T12:00:00Z`))}
              </span>
              <span className="rounded-full border border-cyan-800 bg-cyan-950/60 px-3 py-1.5 text-sm font-bold text-cyan-200">
                {queue.shiftName} Shift
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void enterFullscreen()}
          className="flex shrink-0 items-center gap-2 rounded-xl border border-slate-700 px-4 py-3 text-sm font-bold text-slate-200 hover:bg-slate-800"
          aria-label="Toggle fullscreen"
        >
          <Maximize className="h-4 w-4" />
          <span className="hidden sm:inline">Fullscreen</span>
        </button>
      </header>

      {error && (
        <div role="status" className="mx-auto mt-5 flex max-w-7xl items-center gap-2 rounded-xl border border-amber-800 bg-amber-950/60 px-4 py-3 text-sm text-amber-200">
          <RefreshCw className="h-4 w-4 shrink-0" />
          {error}
          {queue && <span className="text-amber-300"> Reconnecting…</span>}
        </div>
      )}

      {isLoading && !queue ? (
        <div className="flex min-h-[65vh] items-center justify-center text-lg font-semibold text-slate-400">
          Loading live queue…
        </div>
      ) : queue ? (
        <section className="mx-auto mt-8 grid max-w-7xl gap-6 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="flex min-h-[50vh] flex-col items-center justify-center rounded-3xl border border-emerald-800/70 bg-emerald-950/40 p-8 text-center">
            <p className="text-lg font-black uppercase tracking-[0.24em] text-emerald-300 sm:text-2xl">
              Now Serving
            </p>
            <p className="mt-6 break-all font-mono text-[clamp(5rem,18vw,13rem)] font-black leading-none tracking-tight text-white">
              {queue.currentToken || '—'}
            </p>
            <p className="mt-6 text-lg text-slate-300">
              {queue.currentToken ? `Please proceed to Room ${queue.roomNumber}` : 'Please wait for your token'}
            </p>
          </div>

          <div className="rounded-3xl border border-slate-800 bg-slate-900 p-6 sm:p-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-black uppercase tracking-[0.2em] text-cyan-300 sm:text-xl">
                Upcoming Tokens
              </h2>
              <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm font-bold text-slate-200">
                {queue.waitingCount} waiting
              </span>
            </div>
            {queue.waitingTokens.length ? (
              <ol className="mt-6 space-y-3">
                {queue.waitingTokens.map((token, index) => (
                  <li
                    key={token}
                    className={`flex items-center gap-4 rounded-2xl border px-5 py-4 ${
                      index === 0
                        ? 'border-cyan-500 bg-cyan-950/60'
                        : 'border-slate-700 bg-slate-950'
                    }`}
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-800 text-sm font-black text-slate-300">
                      {index + 1}
                    </span>
                    <span className="flex-1 text-sm font-bold text-slate-300">
                      {index === 0 ? 'Next patient' : 'Waiting'}
                    </span>
                    <span className={`break-all font-mono text-2xl font-black sm:text-3xl ${
                      index === 0 ? 'text-cyan-200' : 'text-white'
                    }`}>
                      {token}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mt-10 text-center text-lg font-semibold text-slate-400">No tokens waiting</p>
            )}
          </div>
        </section>
      ) : !isLoading && !error ? (
        <div className="flex min-h-[65vh] items-center justify-center text-lg font-semibold text-slate-400">
          Queue is not available.
        </div>
      ) : null}
    </main>
  );
}
