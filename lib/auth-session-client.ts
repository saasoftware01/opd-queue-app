export type SessionRole = 'admin' | 'reception' | 'patient';

interface SessionResult {
  role: SessionRole;
  session_expires_at: string;
  session_max_expires_at: string;
  account_restored: boolean;
}

function isSessionRole(value: unknown): value is SessionRole {
  return value === 'admin' || value === 'reception' || value === 'patient';
}

export async function establishAppSession(
  accessToken: string,
  rememberMe = false,
  checkAccountRecovery = false
): Promise<SessionResult> {
  const response = await fetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      access_token: accessToken,
      remember_me: rememberMe,
      check_account_recovery: checkAccountRecovery,
    }),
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
    || !('account_restored' in result)
    || typeof result.account_restored !== 'boolean'
  ) {
    throw new Error('The secure session response was invalid.');
  }
  return {
    role: result.role,
    session_expires_at: result.session_expires_at,
    session_max_expires_at: result.session_max_expires_at,
    account_restored: result.account_restored,
  };
}
