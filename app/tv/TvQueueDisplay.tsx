'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock3, Maximize, RefreshCw } from 'lucide-react';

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
  const [currentTime, setCurrentTime] = useState('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isQueueOverflowing, setIsQueueOverflowing] = useState(false);
  const queueListViewportRef = useRef<HTMLDivElement>(null);
  const queueListRef = useRef<HTMLOListElement>(null);
  const queueListTrackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const updateTime = () => {
      setCurrentTime(new Intl.DateTimeFormat('en-IN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
        timeZone: 'Asia/Kolkata',
      }).format(new Date()));
    };

    updateTime();
    const interval = window.setInterval(updateTime, 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    const syncFullscreenState = () => setIsFullscreen(Boolean(document.fullscreenElement));
    syncFullscreenState();
    document.addEventListener('fullscreenchange', syncFullscreenState);
    return () => document.removeEventListener('fullscreenchange', syncFullscreenState);
  }, []);

  useEffect(() => {
    const viewport = queueListViewportRef.current;
    const list = queueListRef.current;
    if (!viewport || !list) return;

    const updateOverflow = () => {
      setIsQueueOverflowing(list.scrollHeight > viewport.clientHeight + 1);
    };
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(viewport);
    observer.observe(list);
    updateOverflow();

    return () => observer.disconnect();
  }, [queue?.waitingTokens.length]);

  useEffect(() => {
    const track = queueListTrackRef.current;
    const tokenCount = queue?.waitingTokens.length ?? 0;
    if (!isQueueOverflowing || !track || tokenCount === 0) return;

    const animation = track.animate(
      [{ transform: 'translateY(0)' }, { transform: 'translateY(-50%)' }],
      {
        duration: Math.max(18000, tokenCount * 2000),
        easing: 'linear',
        iterations: Infinity,
      }
    );

    return () => animation.cancel();
  }, [isQueueOverflowing, queue?.waitingTokens.length]);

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

  const waitingTokenRows = queue?.waitingTokens.map((token, index) => (
    <li
      key={token}
      className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 sm:gap-4 sm:px-4 sm:py-3 ${
        index === 0
          ? 'border-cyan-500 bg-cyan-950/60'
          : 'border-slate-700 bg-slate-950'
      }`}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-800 text-xs font-black text-slate-300 sm:h-9 sm:w-9 sm:text-sm">
        {index + 1}
      </span>
      <span className="flex-1 text-xs font-bold text-slate-300 sm:text-sm">
        {index === 0 ? 'Next patient' : 'Waiting'}
      </span>
      <span className={`break-all font-mono text-xl font-black sm:text-3xl ${
        index === 0 ? 'text-cyan-200' : 'text-white'
      }`}>
        {token}
      </span>
    </li>
  ));

  return (
    <main className="flex h-dvh w-full flex-col overflow-hidden bg-slate-950 px-4 py-4 text-white sm:px-8 sm:py-5 xl:px-10">
      <header className="mx-auto flex w-full max-w-7xl shrink-0 items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div>
          <p className="text-sm font-bold uppercase tracking-[0.2em] text-cyan-400">
            {queue?.clinicName || 'OPD Queue'}
          </p>
          <h1 className="mt-1 text-lg font-bold sm:text-2xl">
            {queue ? `${queue.doctorName} · Room ${queue.roomNumber}` : 'Live Token Display'}
          </h1>
          {queue && (
            <div className="mt-3 flex flex-wrap gap-2">
              <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 sm:text-sm">
                {clinicDateFormatter.format(new Date(`${queue.clinicDate}T12:00:00Z`))}
              </span>
              <span className="rounded-full border border-cyan-800 bg-cyan-950/60 px-3 py-1.5 text-xs font-bold text-cyan-200 sm:text-sm">
                {queue.shiftName} Shift
              </span>
              <span
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold tabular-nums text-slate-200 sm:text-sm"
                aria-label={`Current time ${currentTime} IST`}
              >
                <Clock3 className="h-3.5 w-3.5 text-cyan-300" />
                {currentTime || '--:--:--'} IST
              </span>
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void enterFullscreen()}
          className={`flex shrink-0 items-center gap-2 rounded-xl border border-slate-700 px-3 py-2.5 text-sm font-bold text-slate-200 transition-opacity hover:bg-slate-800 hover:opacity-100 sm:px-4 sm:py-3 ${
            isFullscreen ? 'opacity-30' : 'opacity-75'
          }`}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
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
        <div className="flex min-h-0 flex-1 items-center justify-center text-lg font-semibold text-slate-400">
          Loading live queue…
        </div>
      ) : queue ? (
        <section className="mx-auto mt-4 grid min-h-0 w-full max-w-7xl flex-1 gap-4 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="flex min-h-0 flex-col items-center justify-center overflow-hidden rounded-3xl border border-emerald-800/70 bg-emerald-950/40 p-5 text-center sm:p-8">
            <p className="text-base font-black uppercase tracking-[0.24em] text-emerald-300 sm:text-2xl">
              Now Serving
            </p>
            <p
              key={queue.currentToken || 'idle'}
              className={`mt-4 break-all font-mono text-[clamp(4rem,18vw,13rem)] font-black leading-none tracking-tight sm:mt-6 ${
                queue.currentToken ? 'tv-token-called text-white' : 'text-slate-500'
              }`}
            >
              {queue.currentToken || '--'}
            </p>
            <p className="mt-4 text-sm text-slate-300 sm:mt-6 sm:text-lg">
              {queue.currentToken
                ? `Please proceed to Room ${queue.roomNumber}`
                : 'Please wait for your token to be called'}
            </p>
          </div>

          <div className="flex min-h-0 flex-col overflow-hidden rounded-3xl border border-slate-800 bg-slate-900 p-4 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-black uppercase tracking-[0.16em] text-cyan-300 sm:text-xl">
                Upcoming Tokens
              </h2>
              <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-bold text-slate-200 sm:text-sm">
                {queue.waitingCount} waiting
              </span>
            </div>
            {queue.waitingTokens.length ? (
              <div
                ref={queueListViewportRef}
                role="region"
                aria-label="Upcoming patient tokens"
                className="mt-4 min-h-0 flex-1 pr-1"
                style={{ overflow: 'hidden', scrollbarWidth: 'none' }}
              >
                <div
                  ref={queueListTrackRef}
                  className="flex flex-col"
                >
                  <ol ref={queueListRef} className="space-y-2 pb-2">
                    {waitingTokenRows}
                  </ol>
                  {isQueueOverflowing && (
                    <ol aria-hidden="true" className="space-y-2 pb-2">
                      {waitingTokenRows}
                    </ol>
                  )}
                </div>
              </div>
            ) : (
              <p className="mt-6 flex-1 content-center text-center text-base font-semibold text-slate-400 sm:text-lg">No tokens waiting</p>
            )}
            {queue.waitingCount > 5 && (
              <p className="mt-3 text-right text-xs font-semibold text-slate-400">
                + {queue.waitingCount - 5} more waiting in queue
              </p>
            )}
          </div>
        </section>
      ) : !isLoading && !error ? (
        <div className="flex min-h-0 flex-1 items-center justify-center text-lg font-semibold text-slate-400">
          Queue is not available.
        </div>
      ) : null}
    </main>
  );
}
