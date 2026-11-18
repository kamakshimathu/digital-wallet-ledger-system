import { parseEnv } from './config/env.js';
import { createPool } from './infrastructure/database/pool.js';
import { createHealthRepository } from './repositories/health.repository.js';
import { createReconciliationService } from './services/reconciliation.service.js';
import { startReconciliationScheduler } from './infrastructure/reconciliation-scheduler.js';
import {MockLlmProvider} from './infrastructure/llm.js';
import {createRiskExplanationService} from './services/risk-explanation.service.js';

async function main() {
  const env = parseEnv(process.env);
  const pool = createPool(env.WORKER_DATABASE_URL ?? env.DATABASE_URL, env.DATABASE_POOL_MAX);
  try {
    await createHealthRepository(pool).checkConnection();
    const explanations=createRiskExplanationService(pool,new MockLlmProvider(),env.LLM_TIMEOUT_MS);
    const processRiskBacklog=async()=>{
      if(!env.RECONCILIATION_SCHEDULE_ENABLED)return;
      const now=new Date();const boundary=new Date(now);
      boundary.setUTCHours(env.RECONCILIATION_HOUR_UTC,env.RECONCILIATION_MINUTE_UTC,0,0);
      const cutoff=new Date(now);cutoff.setUTCHours(0,0,0,0);
      if(now<boundary)cutoff.setUTCDate(cutoff.getUTCDate()-1);
      const result=await explanations.processBacklog(cutoff.toISOString());
      if(result.processed)console.log(`Risk explanations: ${result.processed}; provider=deterministic-mock`);
    };
    const scheduler = startReconciliationScheduler(createReconciliationService(pool), {
      enabled: env.RECONCILIATION_SCHEDULE_ENABLED, hour: env.RECONCILIATION_HOUR_UTC,
      minute: env.RECONCILIATION_MINUTE_UTC, pollMs: env.RECONCILIATION_POLL_MS,
      onError: (error) => console.error('Reconciliation execution failed', error instanceof Error ? error.message : 'Unknown error'),
      onResult: (status) => { if (status !== 'idle') console.log(`Reconciliation ${status}`); },
      afterNightly:processRiskBacklog,backgroundWork:processRiskBacklog,
    });
    console.log(`Worker connected; reconciliation nightly ${env.RECONCILIATION_HOUR_UTC}:${String(env.RECONCILIATION_MINUTE_UTC).padStart(2, '0')} UTC; scheduled=${env.RECONCILIATION_SCHEDULE_ENABLED}; manual queue poll=${env.RECONCILIATION_POLL_MS}ms`);
    let stopping = false;
    const shutdown = () => {
      if (stopping) return;
      stopping = true;
      const timeout = setTimeout(() => process.exit(1), 180000).unref();
      void scheduler.stop().then(() => pool.end()).finally(() => clearTimeout(timeout));
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error('Worker startup failed', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
