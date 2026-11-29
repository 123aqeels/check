let inMemorySessionToken: string | null = null;
let interceptorInstalled = false;

export function setSessionToken(token: string | null): void {
  inMemorySessionToken = token;
}

export function getSessionToken(): string | null {
  return inMemorySessionToken;
}

export function installApiFetchInterceptor(): void {
  if (interceptorInstalled || typeof window === 'undefined') return;
  interceptorInstalled = true;

  const originalFetch = window.fetch.bind(window);

  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.pathname + input.search
          : input.url;

    const isApiRequest =
      urlStr.startsWith('/api/') ||
      urlStr === '/api' ||
      (urlStr.startsWith(window.location.origin) &&
        new URL(urlStr).pathname.startsWith('/api/'));

    if (!isApiRequest) {
      return originalFetch(input, init);
    }

    const headers = new Headers(
      init?.headers || (input instanceof Request ? input.headers : undefined)
    );

    if (inMemorySessionToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${inMemorySessionToken}`);
    }

    const nextInit: RequestInit = {
      ...init,
      headers,
      credentials: init?.credentials ?? 'include',
    };

    return originalFetch(input, nextInit);
  };
}
