export type SessionRole = 'admin' | 'reception' | 'patient';

interface SessionResult {
  role: SessionRole;
  session_expires_at: string;
  session_max_expires_at: string;
}

function isSessionRole(value: unknown): value is SessionRole {
  return value === 'admin' || value === 'reception' || value === 'patient';
}

export async function establishAppSession(
  accessToken: string,
  rememberMe = false
): Promise<SessionResult> {
  const response = await fetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: accessToken, remember_me: rememberMe }),
    cache: 'no-store',
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = typeof result === 'object'
      && result !== null
      && 'error' in result
      && typeof result.error === 'string'
      ? result.error
      : 'Unable to create a secure session.';
    throw new Error(message);
  }
  if (
    typeof result !== 'object'
    || result === null
    || !('role' in result)
    || !isSessionRole(result.role)
    || !('session_expires_at' in result)
    || typeof result.session_expires_at !== 'string'
    || !('session_max_expires_at' in result)
    || typeof result.session_max_expires_at !== 'string'
  ) {
    throw new Error('The secure session response was invalid.');
  }
  return {
    role: result.role,
    session_expires_at: result.session_expires_at,
    session_max_expires_at: result.session_max_expires_at,
  };
}
