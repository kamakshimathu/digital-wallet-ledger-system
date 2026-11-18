import { Router } from 'express';
import { createHealthController } from '../controllers/health.controller.js';
import { createHealthService, type DatabaseHealth } from '../services/health.service.js';

export function createHealthRouter(database: DatabaseHealth) {
  const router = Router();
  const controller = createHealthController(createHealthService(database));
  router.get('/health', controller.liveness);
  router.get('/health/ready', controller.readiness);
  return router;
}
