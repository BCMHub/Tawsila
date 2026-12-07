import type { InstallGuard } from './AuthProvider';
type MarkerStore = { read(): Promise<string | null>; write(value: string): Promise<void> };
export function createInstallGuard(markerStore: MarkerStore): InstallGuard & { markVerified(): Promise<void> } {
  return {
    async isFreshInstall() { try { return await markerStore.read() !== 'verified-v1'; } catch { return true; } },
    async markVerified() { await markerStore.write('verified-v1'); },
  };
}
export const installGuard = createInstallGuard({
  async read() {
    const { File, Paths } = await import('expo-file-system');
    const file = new File(Paths.document, 'install-session-guard');
    return file.exists ? file.text() : null;
  },
  async write(value) {
    const { File, Paths } = await import('expo-file-system');
    new File(Paths.document, 'install-session-guard').write(value);
  },
});

export type MarkerFile = { text(): Promise<string>; write(v: string): Promise<void>; readonly exists: boolean };
export type Classification = { value: string } | { absent: true } | { unreadable: true };
export type MarkerWriteError = Error & { submitted: boolean };
export type Marker = {
  write(value: string): Promise<void>;
  queueWrite(value: string): void;
  readAfterWrites(): Promise<string>;
  classify(): Promise<Classification>;
  idle(): Promise<void>;
  known(): 'verified' | 'notVerified' | 'unknown';
};

function knownFromValue(value: string) {
  return value === 'verified-v1' ? 'verified' : 'notVerified';
}

function markerWriteError(cause: unknown, submitted: boolean): MarkerWriteError {
  return Object.assign(new Error('Marker write failed', { cause }), { submitted });
}

export function createMarker(getFile: () => Promise<MarkerFile>): Marker {
  let tail = Promise.resolve();
  let pendingWrites = 0;
  let lastKnown: ReturnType<Marker['known']> = 'unknown';

  function enqueue<T>(step: () => Promise<T>): Promise<T> {
    const result = tail.then(step);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  function write(value: string): Promise<void> {
    pendingWrites += 1;
    return enqueue(async () => {
      lastKnown = 'unknown';
      try {
        let writing: Promise<void>;
        try {
          const file = await getFile();
          writing = file.write(value);
        } catch (cause) {
          throw markerWriteError(cause, false);
        }

        try {
          await writing;
        } catch (cause) {
          throw markerWriteError(cause, true);
        }
        lastKnown = knownFromValue(value);
      } finally {
        pendingWrites -= 1;
      }
    });
  }

  return {
    write,
    queueWrite(value) {
      void write(value).catch(() => undefined);
    },
    readAfterWrites() {
      return enqueue(async () => {
        try {
          const file = await getFile();
          return await file.text();
        } catch {
          lastKnown = 'unknown';
          throw { code: 'absent-or-unreadable' };
        }
      });
    },
    classify() {
      return enqueue(async () => {
        let outcome: Classification;
        try {
          const file = await getFile();
          try {
            outcome = { value: await file.text() };
          } catch {
            outcome = file.exists ? { unreadable: true } : { absent: true };
          }
        } catch {
          outcome = { unreadable: true };
        }
        lastKnown = 'value' in outcome ? knownFromValue(outcome.value) : 'unknown';
        return outcome;
      });
    },
    idle() {
      return tail;
    },
    known() {
      return pendingWrites > 0 ? 'unknown' : lastKnown;
    },
  };
}

export const marker: Marker = createMarker(async () => {
  const { File, Paths } = await import('expo-file-system');
  return new File(Paths.document, 'install-session-guard');
});
