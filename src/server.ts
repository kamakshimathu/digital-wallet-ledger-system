import { createApp } from './app.js';
import { parseEnv } from './config/env.js';
import { createPool } from './infrastructure/database/pool.js';
import { createHealthRepository } from './repositories/health.repository.js';
import { createPaymentService } from './services/payment.service.js';
import { createReconciliationAdminService } from './services/reconciliation-admin.service.js';
import {createFraudEvaluator} from './services/fraud.service.js';
import {createRiskService} from './services/risk.service.js';
import {createStatementService} from './services/statement.service.js';
import {MockLlmProvider} from './infrastructure/llm.js';
import {createAccountService} from './services/account.service.js';
import {createReversalService} from './services/reversal.service.js';

async function main() {
  const env = parseEnv(process.env);
  const pool = createPool(env.DATABASE_URL, env.DATABASE_POOL_MAX);
  try {
    const database = createHealthRepository(pool);
    await database.checkConnection();
    const provider=new MockLlmProvider();
    const server = createApp(database, { service: createPaymentService(pool,createFraudEvaluator()), secret: env.AUTH_TOKEN_SECRET },
      { service: createReconciliationAdminService(pool), secret: env.AUTH_TOKEN_SECRET },
      {risk:createRiskService(pool),statement:createStatementService(pool,provider,env.LLM_TIMEOUT_MS),secret:env.AUTH_TOKEN_SECRET},
      {accounts:createAccountService(pool),reversals:createReversalService(pool),secret:env.AUTH_TOKEN_SECRET}).listen(env.PORT, '0.0.0.0', () => {
      console.log(`API listening on port ${env.PORT}`);
    });
    server.on('error', (error) => {
      console.error('API server failed', error.message);
      void pool.end().finally(() => { process.exitCode = 1; });
    });
    let stopping = false;
    const shutdown = () => {
      if (stopping) return;
      stopping = true;
      const timeout = setTimeout(() => process.exit(1), 10000).unref();
      server.close(() => {
        void pool.end().finally(() => clearTimeout(timeout));
      });
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  } catch (error) {
    await pool.end();
    throw error;
  }
}

main().catch((error: unknown) => {
  console.error('API startup failed', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
});
