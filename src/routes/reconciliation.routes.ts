import { Router } from 'express';
import { createReconciliationController } from '../controllers/reconciliation.controller.js';
import type { ReconciliationAdminService } from '../services/reconciliation-admin.service.js';

export function createReconciliationRouter(service: ReconciliationAdminService, secret: string | undefined) {
  const router = Router({ caseSensitive: true, strict: true });
  router.use((_request, response, next) => { response.set('Cache-Control', 'no-store'); next(); });
  const controller = createReconciliationController(service, secret);
  router.post('/admin/reconciliation/run', controller.post);
  router.get('/admin/reconciliation/runs/:id', controller.get);
  return router;
}
