import 'server-only';

import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js';
import { getValidAppSession } from '@/lib/server/auth-session';

type PatientAuthResult =
  | { admin: SupabaseClient; user: User }
  | { response: Response };

export async function authenticatePatientRequest(request: Request): Promise<PatientAuthResult> {
  const appSession = getValidAppSession(request, 'patient');
  if (!appSession) {
    return { response: Response.json(
      { error: 'A valid patient session is required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    ) };
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const authorization = request.headers.get('authorization');
  const accessToken = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return {
      response: Response.json({ error: 'Patient booking is not configured on the server.' }, { status: 503 }),
    };
  }
  if (!accessToken) {
    return { response: Response.json({ error: 'Sign in is required.' }, { status: 401 }) };
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error } = await authClient.auth.getUser(accessToken);

  if (error || !user || user.id !== appSession.sub) {
    return { response: Response.json({ error: 'Your session is invalid or expired.' }, { status: 401 }) };
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  return { admin, user };
}

export function isPatientAuthFailure(
  result: PatientAuthResult
): result is { response: Response } {
  return 'response' in result;
}
