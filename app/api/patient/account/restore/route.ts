import { authenticatePatientRequest, isPatientAuthFailure } from '@/lib/server/patient-auth';
import { restorePatientAccount } from '@/lib/server/patient-account-restore';

export async function POST(request: Request) {
  const auth = await authenticatePatientRequest(request);
  if (isPatientAuthFailure(auth)) return auth.response;

  const result = await restorePatientAccount(auth.admin, auth.user.id);
  if ('response' in result) return result.response;
  return Response.json({ restored: result.restored }, { headers: { 'Cache-Control': 'no-store' } });
}
