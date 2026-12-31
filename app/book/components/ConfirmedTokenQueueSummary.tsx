'use client';

import type { MouseEvent } from 'react';
import { Info } from 'lucide-react';
import { formatOpdTime } from '@/lib/opd-schedule';

interface ConfirmedTokenQueueSummaryProps {
  nowServingTokenLabel: string | null | undefined;
  patientsAhead: number;
  isCurrentlyServing: boolean;
  waitingBeforeShift: boolean;
  estimatedWait: string | null;
  waitTimeUnavailable: boolean;
  overtime: boolean;
  slotStartTime: string;
  ticketId: string;
  tooltipId: string | null;
  onToggleTooltip: (
    event: MouseEvent<HTMLButtonElement>,
    id: string,
    text: string
  ) => void;
}

export default function ConfirmedTokenQueueSummary({
  nowServingTokenLabel,
  patientsAhead,
  isCurrentlyServing,
  waitingBeforeShift,
  estimatedWait,
  waitTimeUnavailable,
  overtime,
  slotStartTime,
  ticketId,
  tooltipId,
  onToggleTooltip,
}: ConfirmedTokenQueueSummaryProps) {
  return (
    <div className="grid grid-cols-2 gap-3 p-4 rounded-2xl bg-blue-50/60 border border-blue-100">
      <div className="text-center border-r border-blue-200/60 pr-2">
        <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
          Now In Cabin
        </span>
        <span className="text-2xl font-black text-slate-900 font-mono">
          {nowServingTokenLabel && nowServingTokenLabel !== '-' ? nowServingTokenLabel : '—'}
        </span>
      </div>

      <div className="text-center pl-2">
        <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
          Patients Ahead
        </span>
        <span className="text-2xl font-black text-blue-600 font-mono">
          {isCurrentlyServing ? '0' : patientsAhead}
        </span>
      </div>

      <div className="col-span-2 pt-2 border-t border-blue-200/40 text-center">
        <span className="text-xs font-semibold text-slate-600">
          {isCurrentlyServing ? (
            <span className="text-blue-700 font-bold">Doctor is consulting you now.</span>
          ) : waitingBeforeShift ? (
            <>Shift starts at <strong className="text-slate-900">{formatOpdTime(slotStartTime.slice(0, 5))}</strong></>
          ) : (
            <>
              Est. Wait Time: <strong className="text-slate-900">{estimatedWait || (waitTimeUnavailable ? 'Unavailable' : 'Updating...')}</strong>
              {overtime && (
                <button
                  type="button"
                  data-schedule-tooltip-trigger
                  className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-amber-700 hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-600"
                  title="Overtime · Est. wait updates live"
                  aria-label="Overtime · Est. wait updates live"
                  aria-describedby={tooltipId === `overtime-wait-${ticketId}` ? tooltipId : undefined}
                  onClick={(event) => {
                    event.stopPropagation();
                    onToggleTooltip(event, `overtime-wait-${ticketId}`, 'Overtime · Est. wait updates live');
                  }}
                >
                  <Info aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}
        </span>
      </div>
    </div>
  );
}
