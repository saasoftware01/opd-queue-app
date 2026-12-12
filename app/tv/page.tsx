import { Suspense } from 'react';
import TvQueueDisplay from './TvQueueDisplay';

type TvPageProps = {
  searchParams: Promise<{
    doctor_id?: string | string[];
    slot_id?: string | string[];
  }>;
};

async function TvDisplayFromParams({ searchParams }: TvPageProps) {
  const params = await searchParams;
  const doctorId = typeof params.doctor_id === 'string' ? params.doctor_id : '';
  const slotId = typeof params.slot_id === 'string' ? params.slot_id : '';

  return <TvQueueDisplay doctorId={doctorId} slotId={slotId} />;
}

export default function TvPage(props: TvPageProps) {
  return (
    <Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center bg-slate-950 text-lg font-semibold text-slate-400">
          Loading TV display…
        </main>
      }
    >
      <TvDisplayFromParams searchParams={props.searchParams} />
    </Suspense>
  );
}
