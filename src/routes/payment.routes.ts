import { Router } from 'express';
import { createPaymentController } from '../controllers/payment.controller.js';
import type { PaymentService } from '../services/payment.service.js';

export function createPaymentRouter(service: PaymentService, secret: string | undefined) {
  const router = Router({ caseSensitive: true, strict: true });
  router.use((_request, response, next) => { response.set('Cache-Control', 'no-store'); next(); });
  const controller = createPaymentController(service, secret);
  router.post('/transfers/topup', controller.post('/transfers/topup'));
  router.post('/transfers/withdraw', controller.post('/transfers/withdraw'));
  router.post('/transfers', controller.post('/transfers'));
  router.get('/transfers/:id', controller.get);
  return router;
}
