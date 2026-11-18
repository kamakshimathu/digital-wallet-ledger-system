import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextNightly, startReconciliationScheduler } from '../src/infrastructure/reconciliation-scheduler.js';
import { parseEnv } from '../src/config/env.js';

describe('nightly UTC scheduler lifecycle', () => {
  let scheduler: ReturnType<typeof startReconciliationScheduler> | undefined;
  afterEach(async () => { await scheduler?.stop(); scheduler = undefined; vi.useRealTimers(); });
  const options = { enabled: true, hour: 0, minute: 5, pollMs: 1000, onError: vi.fn() };
  it('chooses the next future UTC boundary without silently backfilling missed days', () => {
    expect(nextNightly(new Date('2026-11-17T00:04:59Z'), 0, 5).toISOString()).toBe('2026-11-17T00:05:00.000Z');
    expect(nextNightly(new Date('2026-11-17T00:05:00Z'), 0, 5).toISOString()).toBe('2026-11-18T00:05:00.000Z');
  });
  it('polls queued jobs on startup and invokes one scheduled run at midnight plus five minutes UTC', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-17T00:04:59Z'));
    const run = vi.fn().mockResolvedValue({ status: 'idle' as const });
    scheduler = startReconciliationScheduler({ run }, options);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.mock.calls).toEqual([[true], [true], [false, '2026-11-17']]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(run.mock.calls.filter((call) => call[0] === false)).toHaveLength(1);
  });
  it('can disable nightly work while retaining the durable manual queue consumer', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-17T00:04:59Z'));
    const run = vi.fn().mockResolvedValue({ status: 'idle' as const });
    scheduler = startReconciliationScheduler({ run }, { ...options, enabled: false });
    await vi.advanceTimersByTimeAsync(2000);
    expect(run.mock.calls.every((call) => call[0] === true)).toBe(true);
  });
  it('rejects duplicate schedulers, prevents overlap and waits for active work during shutdown', async () => {
    vi.useFakeTimers(); let release!: () => void;
    const pending = new Promise<{ status: 'idle' }>((resolve) => { release = () => resolve({ status: 'idle' }); });
    const run = vi.fn().mockReturnValue(pending);
    scheduler = startReconciliationScheduler({ run }, options);
    expect(() => startReconciliationScheduler({ run }, options)).toThrow('already runs');
    await vi.advanceTimersByTimeAsync(5000); expect(run).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = scheduler.stop().then(() => { stopped = true; });
    await Promise.resolve(); expect(stopped).toBe(false);
    release(); await stopping; expect(stopped).toBe(true); scheduler = undefined;
    await vi.advanceTimersByTimeAsync(5000); expect(run).toHaveBeenCalledTimes(1);
  });
  it('logs a failed tick and continues polling rather than silently stopping', async () => {
    vi.useFakeTimers(); const onError = vi.fn();
    const run = vi.fn().mockRejectedValueOnce(new Error('Temporary outage')).mockResolvedValue({ status: 'idle' as const });
    scheduler = startReconciliationScheduler({ run }, { ...options, onError });
    await vi.advanceTimersByTimeAsync(1000);
    expect(onError).toHaveBeenCalledOnce(); expect(run).toHaveBeenCalledTimes(2);
  });
  it('validates worker scheduling configuration', () => {
    const env = { DATABASE_URL: 'postgresql://localhost/wallet' };
    expect(parseEnv(env)).toMatchObject({ RECONCILIATION_SCHEDULE_ENABLED: true, RECONCILIATION_HOUR_UTC: 0, RECONCILIATION_MINUTE_UTC: 5 });
    expect(parseEnv({ ...env, RECONCILIATION_SCHEDULE_ENABLED: 'false' }).RECONCILIATION_SCHEDULE_ENABLED).toBe(false);
    for (const invalid of [{ RECONCILIATION_HOUR_UTC: '24' }, { RECONCILIATION_MINUTE_UTC: '60' }, { RECONCILIATION_POLL_MS: '0' }]) {
      expect(() => parseEnv({ ...env, ...invalid })).toThrow();
    }
  });
});
