import type {
  AuthClientInstance, ClientRecord, Failures, HostCore, NewAuthClient, StorageAdapter,
} from './state';

let nextRecordId = 0;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

type SessionShape = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user: { id: string; email?: unknown };
};

export function validSessionShape(session: unknown): session is SessionShape {
  if (!isObject(session)) return false;

  const { access_token, refresh_token, expires_at, user } = session;
  return isNonEmptyString(access_token)
    && isNonEmptyString(refresh_token)
    && typeof expires_at === 'number' && Number.isFinite(expires_at) && expires_at > 0
    && isObject(user) && isNonEmptyString(user.id)
    && !Object.prototype.hasOwnProperty.call(user, '__isUserNotAvailableProxy');
}

export function isValidSession(raw: string): boolean {
  let session: unknown;
  try {
    session = JSON.parse(raw);
  } catch {
    return false;
  }
  return validSessionShape(session);
}

export function newRecord(core: HostCore, raw: StorageAdapter, newAuthClient: NewAuthClient): ClientRecord {
  const { storageKey } = core.deps;
  const sessionKeys = new Set([storageKey, `${storageKey}-user`, `${storageKey}-code-verifier`, `${storageKey}-flows-code-verifier`]);

  async function track<T>(pending: Promise<T>): Promise<T> {
    record.inflight.add(pending);
    try {
      return await pending;
    } finally {
      record.inflight.delete(pending);
    }
  }

  const view: StorageAdapter = {
    async getItem(key) {
      if (record.retired) return null;

      let value: string | null;
      try {
        value = await track(raw.getItem(key));
      } catch {
        record.failures.read += 1;
        if (key === storageKey) {
          record.readSuspect = true;
          record.lastMain = 'failed';
        }
        return null;
      }

      if (key === storageKey) {
        if (value === null) {
          record.lastMain = 'null';
        } else if (!isValidSession(value)) {
          record.lastMain = 'shape';
          record.failures.shape += 1;
          value = null;
        } else {
          record.lastMain = 'valid';
        }
        if (core.fenceFailedReads && record.persistFailed) return null;
      }
      return record.retired ? null : value;
    },

    async setItem(key, value) {
      if (record.retired) return;

      try {
        await track(raw.setItem(key, value));
      } catch {
        record.failures.write += 1;
        if (key === storageKey && core.isTokenOwner(record)) {
          record.persistFailed = true;
          core.callHook('persistFailed', record);
        }
      }
    },

    async removeItem(key) {
      if (record.retired) return;
      if (record.readSuspect && sessionKeys.has(key)) {
        record.failures.suppressedRemove += 1;
        return;
      }

      try {
        await track(raw.removeItem(key));
      } catch {
        record.failures.remove += 1;
      }
    },
  };
  const record: ClientRecord = {
    id: ++nextRecordId,
    client: newAuthClient({
      storage: view,
      storageKey,
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      skipAutoInitialize: true,
    }),
    view,
    retired: false,
    readSuspect: false,
    persistFailed: false,
    lastMain: 'none',
    failures: { read: 0, shape: 0, write: 0, remove: 0, suppressedRemove: 0 },
    inflight: new Set(),
    drain: null,
    chain: Promise.resolve(),
  };
  return record;
}

export function newDeadClient(newAuthClient: NewAuthClient, storageKey: string): AuthClientInstance {
  return newAuthClient({
    storage: {
      getItem: async () => null,
      setItem: async () => undefined,
      removeItem: async () => undefined,
    },
    storageKey,
    persistSession: true,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    skipAutoInitialize: true,
  });
}

export function retire(core: HostCore, record: ClientRecord): void {
  if (record.retired) return;

  record.retired = true;
  if (core.current === record) core.current = null;
  if (core.leaving === record) core.leaving = null;
  if (core.provisional === record) core.provisional = null;
  core.dropOwner(record);
  record.drain = Promise.allSettled([...record.inflight]).then(() => undefined);
  core.callHook('retired', record);
  if (core.attemptRecord() === record) core.onRecordRetired(record);
}

export function retireLive(core: HostCore): void {
  for (const record of [core.provisional, core.current, core.leaving, core.attemptRecord()]) {
    if (record) retire(core, record);
  }
  core.provisional = null;
}

export function failuresOf(record: ClientRecord): Failures {
  return Object.freeze({ ...record.failures });
}

export function changed(record: ClientRecord, snapshot: Failures, op: keyof Failures): boolean {
  return record.failures[op] !== snapshot[op];
}
