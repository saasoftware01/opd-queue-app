import { authenticateAdminRequest, isAdminAuthFailure } from '@/lib/server/admin-auth';

interface AccountDeletionPayload {
  entity?: unknown;
  id?: unknown;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function DELETE(request: Request) {
  const auth = await authenticateAdminRequest(request);
  if (isAdminAuthFailure(auth)) return auth.response;

  let body: AccountDeletionPayload;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  }

  const { entity, id } = body;
  if (
    (entity !== 'clinic' && entity !== 'patient')
    || typeof id !== 'string'
    || !uuidPattern.test(id)
  ) {
    return Response.json({ error: 'A valid clinic or patient account is required.' }, { status: 400 });
  }

  if (entity === 'patient' && id === auth.user.id) {
    return Response.json({ error: 'The account currently signed in as the platform admin cannot be deleted.' }, { status: 409 });
  }

  try {
    if (entity === 'clinic') {
      const { data: clinic, error: clinicError } = await auth.admin
        .from('clinics')
        .select('owner_id')
        .eq('id', id)
        .maybeSingle();

      if (clinicError) {
        console.error('Clinic account owner lookup failed:', clinicError);
        return Response.json({ error: 'Unable to verify the clinic account owner.' }, { status: 500 });
      }
      if (!clinic) {
        return Response.json({ error: 'The account could not be found.' }, { status: 404 });
      }
      if (clinic.owner_id === auth.user.id) {
        return Response.json({ error: 'The account currently signed in as the platform admin cannot be deleted.' }, { status: 409 });
      }
    }

    const { data, error } = await auth.admin.rpc('admin_delete_account', {
      p_account_type: entity,
      p_account_id: id,
      p_actor_id: auth.user.id,
    });

    if (error) {
      console.error('Admin account deletion failed:', error);
      if (error.code === 'PGRST202') {
        return Response.json({
          error: 'Admin account deletion is not installed in Supabase. Apply migration 20261212000100_admin_account_deletion.sql.',
        }, { status: 503 });
      }
      return Response.json({ error: 'Unable to delete this account. No account data was changed.' }, { status: 500 });
    }

    if (!isRecord(data)) {
      console.error('Admin account deletion returned an invalid response:', data);
      return Response.json({ error: 'The account deletion response was invalid.' }, { status: 500 });
    }

    const result = data.result;
    if (result === 'not_found') {
      return Response.json({ error: 'The account could not be found.' }, { status: 404 });
    }
    if (result === 'cannot_delete_admin_account') {
      return Response.json({ error: 'The account currently signed in as the platform admin cannot be deleted.' }, { status: 409 });
    }
    if (result !== 'deleted') {
      console.error('Admin account deletion returned an unknown result:', result);
      return Response.json({ error: 'Unable to delete this account.' }, { status: 500 });
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error('Admin account deletion request failed:', error);
    return Response.json({ error: 'An unexpected error occurred while deleting this account.' }, { status: 500 });
  }
}
