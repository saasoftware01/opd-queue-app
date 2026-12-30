import { authenticatePushRequest, isPushAuthFailure } from '@/lib/server/push-auth';
import { sendPatientPushTestNotification } from '@/lib/server/patient-push';

export async function POST(request: Request) {
  if (process.env.NODE_ENV !== 'development') {
    return Response.json({ error: 'Push testing is only available in development.' }, { status: 404 });
  }

  const auth = await authenticatePushRequest(request);
  if (isPushAuthFailure(auth)) return auth.response;

  try {
    const result = await sendPatientPushTestNotification(auth.admin, auth.user.id);
    if (result.sent === 0 && result.failed === 0) {
      return Response.json({ error: 'No push device is saved for this account.' }, { status: 409 });
    }
    return Response.json(result);
  } catch (error) {
    console.error('[push] Test notification failed:', error);
    return Response.json({
      error: error instanceof Error ? error.message : 'Unable to send a test notification.',
    }, { status: 503 });
  }
}
