import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { createMarker, type Classification, type Marker } from '../../../features/auth/installGuard';
import { assertNoOpenHolds, createClock, createFileDouble, settle } from './harness';

describe('marker', () => {
  afterEach(assertNoOpenHolds);

  it('T9_fifoWrites', async () => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    const firstHold = file.holdNext('write');
    const secondHold = file.holdNext('write');
    let firstDone = false;
    let secondDone = false;
    const first = queue.write('first').then(() => { firstDone = true; });
    const second = queue.write('second').then(() => { secondDone = true; });

    try {
      await firstHold.arrived;
      await settle();
      expect(file.calls.write).toBe(1);
      expect(firstDone).toBe(false);
      expect(secondDone).toBe(false);
      expect(file.bytes()).toBe('old');

      firstHold.release();
      await first;
      await secondHold.arrived;
      await settle();
      expect(file.calls.write).toBe(2);
      expect(secondDone).toBe(false);
      expect(file.bytes()).toBe('first');

      secondHold.release();
      await second;
      expect(file.bytes()).toBe('second');
    } finally {
      firstHold.release();
      secondHold.release();
      await Promise.all([first, second]);
    }
  });

  it.each<[string, (queue: Marker) => Promise<string | Classification>, string | Classification]>([
    ['T9_readWaitsForWrite', queue => queue.readAfterWrites(), 'new'],
    ['T9_classifyWaitsForWrite', queue => queue.classify(), { value: 'new' }],
  ])('%s', async (_id, read, expected) => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    const hold = file.holdNext('write');
    const writing = queue.write('new');
    let readDone = false;
    const reading = read(queue).then(result => {
      readDone = true;
      return result;
    });

    try {
      await hold.arrived;
      await settle();
      expect(readDone).toBe(false);
      expect(file.calls.getFile).toBe(1);
      expect(file.calls.text).toBe(0);

      hold.release();
      await expect(reading).resolves.toEqual(expected);
      expect(file.calls.text).toBe(1);
    } finally {
      hold.release();
      await Promise.all([writing, reading]);
    }
  });

  it('T9_rejectedWrite', async () => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    file.rejectNextWrite('x');

    await expect(queue.write('new')).rejects.toMatchObject({ submitted: true });
    await expect(queue.readAfterWrites()).resolves.toBe('x');
  });

  it('T9_syncWriteThrow', async () => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    file.throwSyncOnNextWrite();

    await expect(queue.write('new')).rejects.toMatchObject({ submitted: false });
    expect(file.bytes()).toBe('old');
    await expect(queue.write('y')).resolves.toBeUndefined();
    expect(file.bytes()).toBe('y');
  });

  it('T9_rejectedQueueWrite', async () => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    file.rejectNextWrite('on disk');

    queue.queueWrite('requested');
    await expect(queue.readAfterWrites()).resolves.toBe('on disk');
    expect(file.calls.write).toBe(1);
  });

  it('T9_readTextThrow', async () => {
    const file = createFileDouble('on disk');
    const queue = createMarker(file.getFile);
    file.failText(1);

    await expect(queue.readAfterWrites()).rejects.toEqual({ code: 'absent-or-unreadable' });
    await expect(queue.readAfterWrites()).resolves.toBe('on disk');
  });

  it('T9_classifyValue', async () => {
    const file = createFileDouble('on disk');
    file.existsReturns('throw');
    const queue = createMarker(file.getFile);

    await expect(queue.classify()).resolves.toEqual({ value: 'on disk' });
    expect(file.calls.text).toBe(1);
    expect(file.calls.exists).toBe(0);
  });

  it.each<[string, boolean | 'throw', Classification]>([
    ['T9_classifyAbsent', false, { absent: true }],
    ['T9_classifyExists', true, { unreadable: true }],
    ['T9_classifyExistsThrow', 'throw', { unreadable: true }],
  ])('%s', async (_id, exists, expected) => {
    const file = createFileDouble('on disk');
    file.failText(1);
    file.existsReturns(exists);
    const queue = createMarker(file.getFile);

    await expect(queue.classify()).resolves.toEqual(expected);
    expect(file.calls.exists).toBe(1);
    await expect(queue.classify()).resolves.toEqual({ value: 'on disk' });
  });

  it('T9_callerTimeout', async () => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    const hold = file.holdNext('write');
    const { clock, advance } = createClock();
    const first = queue.write('first');
    const timeout = new Promise<'timed out'>(resolve => {
      clock.setTimeout(() => resolve('timed out'), 5);
    });
    const caller = Promise.race([first, timeout]);
    let second: Promise<void> | undefined;

    try {
      await hold.arrived;
      await settle();
      advance(5);
      await expect(caller).resolves.toBe('timed out');

      second = queue.write('second');
      await settle();
      expect(file.calls.write).toBe(1);
      expect(file.bytes()).toBe('old');

      hold.release();
      await first;
      await second;
      expect(file.calls.write).toBe(2);
      expect(file.bytes()).toBe('second');
    } finally {
      hold.release();
      await Promise.all([first, second]);
    }
  });

  it('T9_knownTransitions', async () => {
    const file = createFileDouble(null);
    const queue = createMarker(file.getFile);
    expect(queue.known()).toBe('unknown');

    await queue.write('verified-v1');
    expect(queue.known()).toBe('verified');
    await queue.write('signed-out-v1');
    expect(queue.known()).toBe('notVerified');

    file.rejectNextWrite('verified-v1');
    await expect(queue.write('unused')).rejects.toMatchObject({ submitted: true });
    expect(queue.known()).toBe('unknown');
    await expect(queue.readAfterWrites()).resolves.toBe('verified-v1');
    expect(queue.known()).toBe('unknown');
    await expect(queue.classify()).resolves.toEqual({ value: 'verified-v1' });
    expect(queue.known()).toBe('verified');

    file.failText(1);
    await expect(queue.readAfterWrites()).rejects.toEqual({ code: 'absent-or-unreadable' });
    expect(queue.known()).toBe('unknown');

    file.rejectNextWrite('signed-out-v1');
    await expect(queue.write('unused')).rejects.toMatchObject({ submitted: true });
    await expect(queue.classify()).resolves.toEqual({ value: 'signed-out-v1' });
    expect(queue.known()).toBe('notVerified');

    file.failText(1);
    await expect(queue.classify()).resolves.toEqual({ unreadable: true });
    expect(queue.known()).toBe('unknown');

    await queue.write('verified-v1');
    file.failText(1);
    file.existsReturns(false);
    await expect(queue.classify()).resolves.toEqual({ absent: true });
    expect(queue.known()).toBe('unknown');
  });

  it('T9_knownWhileWritePending', async () => {
    const file = createFileDouble('verified-v1');
    const queue = createMarker(file.getFile);
    await expect(queue.classify()).resolves.toEqual({ value: 'verified-v1' });
    expect(queue.known()).toBe('verified');
    const textHold = file.holdNext('text');
    const writeHold = file.holdNext('write');
    const classifying = queue.classify();
    const writing = queue.write('signed-out-v1');

    try {
      await textHold.arrived;
      expect(queue.known()).toBe('unknown');
      expect(file.calls.write).toBe(0);

      textHold.release();
      await expect(classifying).resolves.toEqual({ value: 'verified-v1' });
      await writeHold.arrived;
      expect(queue.known()).toBe('unknown');

      writeHold.release();
      await writing;
      expect(queue.known()).toBe('notVerified');
    } finally {
      textHold.release();
      writeHold.release();
      await Promise.all([classifying, writing]);
    }
  });

  it('T9_idleWaitsForSubmitted', async () => {
    const file = createFileDouble('old');
    const queue = createMarker(file.getFile);
    const writeHold = file.holdNext('write');
    const textHold = file.holdNext('text');
    const laterHold = file.holdNext('write');
    const writing = queue.write('new');
    const classifying = queue.classify();
    let idleDone = false;
    const idle = queue.idle().then(() => { idleDone = true; });
    const later = queue.write('later');

    try {
      await writeHold.arrived;
      await settle();
      expect(idleDone).toBe(false);

      writeHold.release();
      await textHold.arrived;
      await settle();
      expect(idleDone).toBe(false);

      textHold.release();
      await laterHold.arrived;
      await settle();
      expect(idleDone).toBe(true);
      await expect(classifying).resolves.toEqual({ value: 'new' });

      laterHold.release();
      await later;
      expect(file.bytes()).toBe('later');
    } finally {
      writeHold.release();
      textHold.release();
      laterHold.release();
      await Promise.all([writing, classifying, idle, later]);
    }
  });

  it.each<[string, (queue: Marker) => Promise<void>, (queue: Marker) => Promise<void>, string]>([
    ['PG24_write', async queue => {
      await expect(queue.write('new')).rejects.toMatchObject({ submitted: false });
    }, async queue => {
      await expect(queue.write('new')).resolves.toBeUndefined();
    }, 'new'],
    ['PG24_readAfterWrites', async queue => {
      await expect(queue.readAfterWrites()).rejects.toEqual({ code: 'absent-or-unreadable' });
    }, async queue => {
      await expect(queue.readAfterWrites()).resolves.toBe('old');
    }, 'old'],
    ['PG24_classify', async queue => {
      await expect(queue.classify()).resolves.toEqual({ unreadable: true });
    }, async queue => {
      await expect(queue.classify()).resolves.toEqual({ value: 'old' });
    }, 'old'],
  ])('%s', async (_id, assertFailure, assertSuccess, expectedBytes) => {
    const file = createFileDouble('old');
    file.failGetFile(1);
    const firstAcquisition = Promise.withResolvers<void>();
    const secondAcquisition = Promise.withResolvers<void>();
    const queue = createMarker(() => {
      const result = file.getFile();
      if (file.calls.getFile === 1) firstAcquisition.resolve();
      if (file.calls.getFile === 2) secondAcquisition.resolve();
      return result;
    });

    await Promise.all([firstAcquisition.promise, assertFailure(queue)]);
    expect(file.calls).toEqual({ getFile: 1, write: 0, text: 0, exists: 0 });
    expect(file.bytes()).toBe('old');

    await Promise.all([secondAcquisition.promise, assertSuccess(queue)]);
    expect(file.calls.getFile).toBe(2);
    expect(file.bytes()).toBe(expectedBytes);
  });

  it('G93_lazyNativeAccess', async () => {
    let importCalls = 0;
    const constructFile = jest.fn<(directory: string, name: string) => { text(): Promise<string> }>(() => ({ text: async () => 'on disk' }));
    try {
      await jest.isolateModulesAsync(async () => {
        jest.doMock('expo-file-system', () => {
          importCalls += 1;
          return { File: constructFile, Paths: { document: 'document' } };
        });
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { marker } = require('../../../features/auth/installGuard') as typeof import('../../../features/auth/installGuard');

        expect(importCalls).toBe(0);
        expect(constructFile).toHaveBeenCalledTimes(0);

        const result = await marker.classify();
        expect(importCalls).toBe(1);
        expect(constructFile).toHaveBeenCalledTimes(1);
        expect(constructFile).toHaveBeenCalledWith('document', 'install-session-guard');
        expect(result).toEqual({ value: 'on disk' });
      });
    } finally {
      jest.dontMock('expo-file-system');
    }
  });
});
