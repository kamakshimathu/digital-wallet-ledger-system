import type { Request, Response } from 'express';
import type { createHealthService } from '../services/health.service.js';

export function createHealthController(service: ReturnType<typeof createHealthService>) {
  return {
    liveness(_request: Request, response: Response) {
      response.json({ status: 'ok' });
    },
    async readiness(_request: Request, response: Response) {
      const result = await service.readiness();
      response.status(result.ready ? 200 : 503).json({
        status: result.ready ? 'ok' : 'unavailable',
        database: result.ready ? 'up' : 'down',
      });
    },
  };
}
