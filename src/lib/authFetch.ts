/** Business requests share the session cookie; credentials never enter browser storage. */
export async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, { ...init, credentials: 'same-origin' });
  if (response.status === 401) window.dispatchEvent(new Event('millplan-auth-expired'));
  if (response.status === 403) {
    const body = await response.clone().json().catch(() => null);
    if (body?.error?.code === 'PASSWORD_CHANGE_REQUIRED') window.dispatchEvent(new Event('millplan-auth-refresh'));
  }
  return response;
}
