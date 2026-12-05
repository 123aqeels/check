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
  if (res.headers.get('X-Hub-Serverless') !== '1') return false;
  const revHeader = res.headers.get('X-Hub-Db-Rev');
  if (revHeader === null) return false;
  const serverRev = Number(revHeader);
  const serverState = res.headers.get('X-Hub-Db-State') || '';
  if (!Number.isFinite(serverRev)) return false;
  if (serverRev < local.rev) return true;
  if (serverRev === local.rev && serverState !== local.stateId) return true;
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

  let response = await window.fetch(input, {
    ...init,
    headers,
    body: bodyToSend,
    credentials: init?.credentials ?? 'include',
  });

  // If a GET/HEAD request landed on a cold/stale serverless instance, atomically restore & execute in one container invocation
  const isReadMethod = method === 'GET' || method === 'HEAD';
  const apiPath = extractApiPath(input);
  if (
    isReadMethod &&
    syncSnap?.snapshot &&
    apiPath &&
    !apiPath.startsWith('/api/sync/') &&
    isServerStale(response, syncSnap)
  ) {
    const proxyHeaders = new Headers();
    const authHeader = headers.get('Authorization');
    if (authHeader) proxyHeaders.set('Authorization', authHeader);
    proxyHeaders.set('Content-Type', 'application/json');

    const proxyRes = await window.fetch('/api/sync/proxy', {
      method: 'POST',
      headers: proxyHeaders,
      body: JSON.stringify({
        snapshot: syncSnap.snapshot,
        method,
        path: apiPath,
      }),
      credentials: init?.credentials ?? 'include',
    });

    if (proxyRes.headers.get('X-Hub-Sync-Invalid') === '1') {
      clearSyncSnapshot();
    } else {
      response = proxyRes;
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
