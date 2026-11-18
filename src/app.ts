import express, { type ErrorRequestHandler } from 'express';
import { createHealthRouter } from './routes/health.routes.js';
import type { DatabaseHealth } from './services/health.service.js';
import { createPaymentRouter } from './routes/payment.routes.js';
import type { PaymentService } from './services/payment.service.js';
import { HttpError } from './domain/http.js';
import { createReconciliationRouter } from './routes/reconciliation.routes.js';
import type { ReconciliationAdminService } from './services/reconciliation-admin.service.js';
import {createIntelligenceRouter} from './routes/intelligence.routes.js';
import type {IntelligenceServices} from './controllers/intelligence.controller.js';
import {createCompletionRouter} from './routes/completion.routes.js';
import type {CompletionServices} from './controllers/completion.controller.js';

export function createApp(database: DatabaseHealth, payments?: { service: PaymentService; secret: string | undefined },
  reconciliation?: { service: ReconciliationAdminService; secret: string | undefined },intelligence?:IntelligenceServices,completion?:CompletionServices) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.use(express.json({ limit: '100kb' }));
  app.use(createHealthRouter(database));
  if (payments) app.use(createPaymentRouter(payments.service, payments.secret));
  if (reconciliation) app.use(createReconciliationRouter(reconciliation.service, reconciliation.secret));
  if(intelligence)app.use(createIntelligenceRouter(intelligence));
  if(completion)app.use(createCompletionRouter(completion));
  app.use((_request, response) => {
    response.status(404).json({ error: 'Not found' });
  });
  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, _next) => {
    if (error instanceof HttpError) {
      if (error.status === 401) response.set('WWW-Authenticate', 'Bearer');
      if ((error.status === 409 && ['REQUEST_IN_PROGRESS', 'REQUEST_BUSY', 'RECONCILIATION_BUSY'].includes(error.code)) || error.status === 503) response.set('Retry-After', '1');
      response.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    const status = error instanceof SyntaxError ? 400 : 500;
    response.status(status).json({ error: status === 400 ? 'Invalid JSON' : 'Internal server error' });
  };
  app.use(errorHandler);
  return app;
}
