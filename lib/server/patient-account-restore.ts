import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

const noStore = { 'Cache-Control': 'no-store' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function restorePatientAccount(
  admin: SupabaseClient,
  userId: string
): Promise<{ restored: boolean } | { response: Response }> {
  const { data, error } = await admin.rpc('restore_patient_account', {
    p_patient_user_id: userId,
  });
  if (error) {
    console.error('Patient account restore check failed:', error);
    if (error.code === 'PGRST202' || error.code === '42883') {
      return {
        response: Response.json({
          error: 'Patient account recovery is not installed in Supabase. Apply migration 20261129000200_patient_account_deletion_grace_period.sql.',
        }, { status: 503, headers: noStore }),
      };
    }
    return {
      response: Response.json({ error: 'Unable to verify your account status.' }, { status: 500, headers: noStore }),
    };
  }

  if (!isRecord(data) || typeof data.result !== 'string') {
    console.error('Patient account restore returned an invalid response:', data);
    return {
      response: Response.json({ error: 'The account recovery response was invalid.' }, { status: 500, headers: noStore }),
    };
  }

  switch (data.result) {
    case 'restored':
      return { restored: true };
    case 'active':
      return { restored: false };
    case 'expired':
    case 'anonymized': {
      const { error: purgeError } = await admin.rpc('purge_expired_deleted_patient', {
        p_patient_user_id: userId,
      });
      if (purgeError) {
        console.error('Expired patient account anonymization failed:', purgeError);
        return {
          response: Response.json({
            error: 'Your account recovery period has ended. Please register again.',
          }, { status: 503, headers: noStore }),
        };
      }
      return {
        response: Response.json({
          error: 'The 30-day account recovery period has ended. Please register again to create a new account.',
        }, { status: 410, headers: noStore }),
      };
    }
    case 'not_patient':
      return {
        response: Response.json({ error: 'Patient account not found.' }, { status: 403, headers: noStore }),
      };
    default:
      console.error('Patient account restore returned an unknown result:', data.result);
      return {
        response: Response.json({ error: 'Unable to verify your account status.' }, { status: 500, headers: noStore }),
      };
  }
}
