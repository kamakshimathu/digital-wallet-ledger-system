import type { createReconciliationService } from '../services/reconciliation.service.js';

let active = false;
export function nextNightly(now: Date, hour: number, minute: number): Date {
  const next = new Date(now);
  next.setUTCHours(hour, minute, 0, 0);
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}
export function startReconciliationScheduler(service: ReturnType<typeof createReconciliationService>, options: {
  enabled: boolean; hour: number; minute: number; pollMs: number;
  onError: (error: unknown) => void; onResult?: (status: string) => void; now?: () => Date; afterNightly?:()=>Promise<void>; backgroundWork?:()=>Promise<void>;
}) {
  if (active) throw new Error('A reconciliation scheduler already runs in this process');
  active = true;
  const now = options.now ?? (() => new Date());
  let next = nextNightly(now(), options.hour, options.minute);
  let stopping = false;
  let inFlight: Promise<void> | undefined;
  const tick = () => {
    if (stopping || inFlight) return;
    inFlight = (async () => {
      const queued = await service.run(true);
      options.onResult?.(queued.status);
      if (options.enabled && now() >= next) {
        const day = now().toISOString().slice(0, 10);
        next = nextNightly(now(), options.hour, options.minute);
        const nightly = await service.run(false, day);
        options.onResult?.(nightly.status);
        await options.afterNightly?.();
      } else await options.backgroundWork?.();
    })().catch(options.onError).finally(() => { inFlight = undefined; });
  };
  const timer = setInterval(tick, options.pollMs);
  tick(); // Durable manual admissions resume immediately after worker restart.
  return {
    async stop() {
      stopping = true; clearInterval(timer);
      await inFlight;
      active = false;
    },
  };
}
