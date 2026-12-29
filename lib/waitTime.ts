export interface WaitTimeToken {
  token_code?: string | null;
  status?: string | null;
  token_number?: number | null;
  priority?: string | null;
  called_at?: string | null;
  completed_at?: string | null;
  created_at?: string | null;
}

export interface WaitTimeEstimateInput {
  ticket: WaitTimeToken;
  queueTokens: WaitTimeToken[];
  now: Date | string | number;
}

const TERMINAL_STATUSES = new Set(['cancelled', 'expired', 'skipped']);
const CURRENT_STATUSES = new Set(['in-consultation', 'in_progress', 'in-progress', 'called']);

function timestamp(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function tokenNumber(token: WaitTimeToken): number {
  return typeof token.token_number === 'number' && Number.isFinite(token.token_number)
    ? token.token_number
    : Number.POSITIVE_INFINITY;
}

function isEarlierInQueue(candidate: WaitTimeToken, ticket: WaitTimeToken): boolean {
  const candidateEmergency = candidate.priority === 'emergency';
  const ticketEmergency = ticket.priority === 'emergency';
  if (candidateEmergency !== ticketEmergency) return candidateEmergency;

  const numberDifference = tokenNumber(candidate) - tokenNumber(ticket);
  if (numberDifference !== 0) return numberDifference < 0;

  const candidateCreatedAt = timestamp(candidate.created_at);
  const ticketCreatedAt = timestamp(ticket.created_at);
  return candidateCreatedAt !== null
    && ticketCreatedAt !== null
    && candidateCreatedAt < ticketCreatedAt;
}

export function getWaitingPatientsAhead(
  ticket: WaitTimeToken,
  queueTokens: WaitTimeToken[]
): number {
  if (ticket.status?.toLowerCase() !== 'waiting') return 0;
  return queueTokens.filter((token) =>
    token.status?.toLowerCase() === 'waiting'
    && !TERMINAL_STATUSES.has(token.status.toLowerCase())
    && isEarlierInQueue(token, ticket)
  ).length;
}

function formatRange(estimate: number): string {
  const safeEstimate = Number.isFinite(estimate) ? Math.max(1, estimate) : 1;
  const lower = Math.max(1, Math.floor(safeEstimate * 0.85));
  const upper = Math.max(lower + 2, Math.ceil(safeEstimate * 1.15));
  return `~${lower}–${upper} min`;
}

export function getEstimatedWaitTime({
  ticket,
  queueTokens,
  now,
}: WaitTimeEstimateInput): string | null {
  const status = ticket.status?.toLowerCase() || '';
  if (TERMINAL_STATUSES.has(status)) return null;
  if (CURRENT_STATUSES.has(status)) return 'Now serving';
  if (status !== 'waiting') return null;

  const activePatient = queueTokens.find((token) =>
    token.status && CURRENT_STATUSES.has(token.status.toLowerCase())
  );
  const waitingAhead = getWaitingPatientsAhead(ticket, queueTokens);

  if (waitingAhead === 0 && !activePatient) return "You're next";

  const validDurations = queueTokens
    .filter((token) => token.status?.toLowerCase() === 'completed')
    .map((token) => {
      const calledAt = timestamp(token.called_at);
      const completedAt = timestamp(token.completed_at);
      if (calledAt === null || completedAt === null) return null;
      const duration = (completedAt - calledAt) / 60_000;
      return duration >= 1 && duration <= 45
        ? { duration, completedAt }
        : null;
    })
    .filter((item): item is { duration: number; completedAt: number } => item !== null)
    .sort((first, second) => second.completedAt - first.completedAt)
    .slice(0, 10);

  if (validDurations.length < 3) {
    const patientsToServe = waitingAhead + (activePatient ? 1 : 0);
    return `~${patientsToServe * 5}–${patientsToServe * 10} min`;
  }

  const averageMinutes = validDurations.reduce((total, item) => total + item.duration, 0)
    / validDurations.length + 1;
  let remainingCurrent = 0;
  if (activePatient) {
    const nowValue = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const calledAt = timestamp(activePatient.called_at);
    const elapsedMinutes = calledAt !== null && Number.isFinite(nowValue)
      ? Math.max(0, (nowValue - calledAt) / 60_000)
      : 0;
    remainingCurrent = Math.max(1, averageMinutes - elapsedMinutes);
  }

  return formatRange(remainingCurrent + waitingAhead * averageMinutes);
}
