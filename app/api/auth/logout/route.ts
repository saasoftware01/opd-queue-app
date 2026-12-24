import { cookies } from 'next/headers';
import { createClient } from '@supabase/supabase-js';
import {
  AUTH_SESSION_COOKIE,
  expiredSessionCookieOptions,
  readSessionCookie,
  verifyAppSession,
} from '@/lib/server/auth-session';

const noStore = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const session = verifyAppSession(readSessionCookie(request));
  cookieStore.set(AUTH_SESSION_COOKIE, '', expiredSessionCookieOptions());

  const accessToken = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!accessToken) return Response.json({ success: true }, { headers: noStore });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return Response.json({ error: 'Server-side sign out is not configured; the browser cookie was cleared.' }, {
      status: 503,
      headers: noStore,
    });
  }

  const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error: userError } = await authClient.auth.getUser(accessToken);
  if (userError || !user || (session && user.id !== session.sub)) {
    return Response.json({ error: 'The Supabase session could not be verified; the browser cookie was cleared.' }, {
      status: 401,
      headers: noStore,
    });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { error } = await admin.auth.admin.signOut(accessToken, 'global');
  if (error) {
    console.error('Supabase server-side sign out failed:', error);
    return Response.json({ error: 'Unable to revoke the Supabase session; the browser cookie was cleared.' }, {
      status: 502,
      headers: noStore,
    });
  }

  return Response.json({ success: true }, { headers: noStore });
}
