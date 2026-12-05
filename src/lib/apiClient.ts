interface ServerlessSyncSnapshot {
  rev: number;
  stateId: string;
  snapshot: string;
}

const SYNC_STORAGE_KEY = 'hub_plant_serverless_sync_v1';

let inMemorySessionToken: string | null = null;
let inMemorySyncSnapshot: ServerlessSyncSnapshot | null = loadStoredSnapshot();
let restoreInFlight: Promise<void> | null = null;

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

async function restoreSnapshotOnServer(snapshot: string): Promise<void> {
  if (restoreInFlight) {
    return restoreInFlight;
  }
  restoreInFlight = (async () => {
    try {
      await window.fetch('/api/sync/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshot }),
        credentials: 'include',
      });
    } catch {
      // ignore network failure
    } finally {
      restoreInFlight = null;
    }
  })();
  return restoreInFlight;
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
  if (
    syncSnap?.snapshot &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
    typeof bodyToSend === 'string' &&
    bodyToSend.trim().startsWith('{')
  ) {
    try {
      const parsed = JSON.parse(bodyToSend) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed._syncSnapshot = syncSnap.snapshot;
        bodyToSend = JSON.stringify(parsed);
      }
    } catch {
      // keep original body if not valid JSON
    }
  }

  const doFetch = () =>
    window.fetch(input, {
      ...init,
      headers,
      body: bodyToSend,
      credentials: init?.credentials ?? 'include',
    });

  let response = await doFetch();

  // If a GET/HEAD request landed on a cold/stale serverless instance, restore encrypted state and retry
  const isReadMethod = method === 'GET' || method === 'HEAD';
  let attempts = 0;
  while (isReadMethod && syncSnap?.snapshot && isServerStale(response, syncSnap) && attempts < 3) {
    attempts++;
    await restoreSnapshotOnServer(syncSnap.snapshot);
    response = await doFetch();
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
