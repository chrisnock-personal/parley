// Headers for every API call. The controller requires X-Parley-Request on
// writes that carry a session cookie (requireAppRequestHeader), and the
// client's login cookie is one of them, so every call sends it.
export const APP_REQUEST_HEADER = 'X-Parley-Request';

export function requestHeaders(token: string | null): Record<string, string> {
  const headers: Record<string, string> = { [APP_REQUEST_HEADER]: '1' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}
