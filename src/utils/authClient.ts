// Session bearer token held strictly in JS memory (never localStorage or sessionStorage).
let memoryToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setMemorySessionToken(token: string | null): void {
  memoryToken = token;
}

export function clearMemorySessionToken(): void {
  memoryToken = null;
}

export function onUnauthorizedResponse(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }

  const response = await fetch(input, {
    ...init,
    headers,
    credentials: 'same-origin',
  });

  if (response.status === 401) {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.pathname : input.url;
    if (!urlStr.includes('/api/auth/')) {
      memoryToken = null;
      unauthorizedHandler?.();
    }
  }

  return response;
}
