interface ServerlessSyncSnapshot {
  rev: number;
  stateId: string;
  snapshot: string;
}

const SYNC_STORAGE_KEY = 'hub_plant_serverless_sync_v1';

let inMemorySessionToken: string | null = null;
let inMemorySyncSnapshot: ServerlessSyncSnapshot | null = loadStoredSnapshot();

function loadStoredSnapshot(): ServerlessSyncSnapshot | null {
  try {
    const raw = window.localStorage.getItem(SYNC_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ServerlessSyncSnapshot>;
    if (
      typeof parsed?.rev === 'number' &&
      typeof parsed?.stateId === 'string' &&
      typeof parsed?.snapshot === 'string' &&
      parsed.snapshot.startsWith('v1.')
    ) {
      return { rev: parsed.rev, stateId: parsed.stateId, snapshot: parsed.snapshot };
    }
  } catch {
    // ignore storage read error
  }
  return null;
}

function saveSyncSnapshot(next: ServerlessSyncSnapshot): void {
  if (
    inMemorySyncSnapshot &&
    (next.rev < inMemorySyncSnapshot.rev ||
      (next.rev === inMemorySyncSnapshot.rev && next.stateId === inMemorySyncSnapshot.stateId))
  ) {
    return;
  }
  inMemorySyncSnapshot = next;
  try {
    window.localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore quota/private mode error
  }
}

function clearSyncSnapshot(): void {
  inMemorySyncSnapshot = null;
  try {
    window.localStorage.removeItem(SYNC_STORAGE_KEY);
  } catch {
    // ignore storage error
  }
}

function extractApiPath(input: RequestInfo | URL): string | null {
  try {
    if (typeof input === 'string') {
      if (input.startsWith('/api/')) return input;
      const u = new URL(input, window.location.origin);
      return u.pathname.startsWith('/api/') ? `${u.pathname}${u.search}` : null;
    }
    if (input instanceof URL) {
      return input.pathname.startsWith('/api/') ? `${input.pathname}${input.search}` : null;
    }
    const u = new URL(input.url, window.location.origin);
    return u.pathname.startsWith('/api/') ? `${u.pathname}${u.search}` : null;
  } catch {
    return null;
  }
}

function isServerStale(res: Response, local: ServerlessSyncSnapshot): boolean {
  const isServerlessHdr = res.headers.get('X-Hub-Serverless');
  const revHeader = res.headers.get('X-Hub-Db-Rev');
  if (isServerlessHdr === '1') {
    if (revHeader === null) return true;
    const serverRev = Number(revHeader);
    const serverState = res.headers.get('X-Hub-Db-State') || '';
    if (!Number.isFinite(serverRev)) return true;
    if (serverRev < local.rev) return true;
    if (serverRev === local.rev && serverState !== local.stateId) return true;
    return false;
  }
  // If we already hold a serverless snapshot from an earlier mutation/login, handle 401 or stripped headers gracefully
  if (res.status === 401) return true;
  if (revHeader !== null) {
    const serverRev = Number(revHeader);
    const serverState = res.headers.get('X-Hub-Db-State') || '';
    if (Number.isFinite(serverRev)) {
      if (serverRev < local.rev) return true;
      if (serverRev === local.rev && serverState !== local.stateId) return true;
    }
  }
  return false;
}

export function setSessionToken(token: string | null): void {
  inMemorySessionToken = token;
}

export function getSessionToken(): string | null {
  return inMemorySessionToken;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const headers = new Headers(
    init?.headers || (input instanceof Request ? input.headers : undefined)
  );

  if (inMemorySessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemorySessionToken}`);
  }

  let bodyToSend = init?.body;
  const syncSnap = inMemorySyncSnapshot;
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  if (syncSnap?.snapshot && isMutation) {
    if (typeof bodyToSend === 'string' && bodyToSend.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(bodyToSend) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsed._syncSnapshot = syncSnap.snapshot;
          bodyToSend = JSON.stringify(parsed);
        }
      } catch {
        // keep original body if not valid JSON
      }
    } else if (bodyToSend === undefined || bodyToSend === null) {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      bodyToSend = JSON.stringify({ _syncSnapshot: syncSnap.snapshot });
    }
  }

  const isReadMethod = method === 'GET' || method === 'HEAD';
  const apiPath = extractApiPath(input);
  const executeViaSyncProxy = async (snapToken: string): Promise<Response | null> => {
    if (!apiPath) return null;
    const proxyHeaders = new Headers();
    const authHeader = headers.get('Authorization');
    if (authHeader) proxyHeaders.set('Authorization', authHeader);
    proxyHeaders.set('Content-Type', 'application/json');

    const proxyRes = await window.fetch('/api/sync/proxy', {
      method: 'POST',
      headers: proxyHeaders,
      body: JSON.stringify({
        snapshot: snapToken,
        method,
        path: apiPath,
      }),
      cache: 'no-store',
      credentials: init?.credentials ?? 'include',
    });

    if (proxyRes.headers.get('X-Hub-Sync-Invalid') === '1') {
      clearSyncSnapshot();
      return null;
    }
    return proxyRes;
  };

  // Critical user/host/session/excel reads go directly through atomic /api/sync/proxy when holding a serverless snapshot
  const shouldPreProxy =
    isReadMethod &&
    Boolean(syncSnap?.snapshot) &&
    Boolean(apiPath) &&
    !apiPath!.startsWith('/api/sync/') &&
    (apiPath!.startsWith('/api/users') ||
      apiPath!.startsWith('/api/hosts') ||
      apiPath!.startsWith('/api/auth/me') ||
      apiPath!.startsWith('/api/excel/'));

  let response: Response;
  if (shouldPreProxy && syncSnap?.snapshot) {
    const proxied = await executeViaSyncProxy(syncSnap.snapshot);
    if (proxied) {
      response = proxied;
    } else {
      response = await window.fetch(input, {
        ...init,
        headers,
        body: bodyToSend,
        cache: init?.cache ?? 'no-store',
        credentials: init?.credentials ?? 'include',
      });
    }
  } else {
    response = await window.fetch(input, {
      ...init,
      headers,
      body: bodyToSend,
      cache: init?.cache ?? 'no-store',
      credentials: init?.credentials ?? 'include',
    });

    if (
      isReadMethod &&
      syncSnap?.snapshot &&
      apiPath &&
      !apiPath.startsWith('/api/sync/') &&
      isServerStale(response, syncSnap)
    ) {
      const proxied = await executeViaSyncProxy(syncSnap.snapshot);
      if (proxied) {
        response = proxied;
      }
    }
  }

  if (response.ok && (response.headers.get('content-type') || '').includes('application/json')) {
    try {
      const cloned = response.clone();
      const data = (await cloned.json()) as { _syncSnapshot?: ServerlessSyncSnapshot } | null;
      if (
        data?._syncSnapshot &&
        typeof data._syncSnapshot.rev === 'number' &&
        typeof data._syncSnapshot.stateId === 'string' &&
        typeof data._syncSnapshot.snapshot === 'string'
      ) {
        saveSyncSnapshot(data._syncSnapshot);
      }
    } catch {
      // ignore non-JSON or unreadable clone
    }
  }

  return response;
}
