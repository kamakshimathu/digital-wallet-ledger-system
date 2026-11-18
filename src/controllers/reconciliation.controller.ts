import type { Request, Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../infrastructure/auth.js';
import { HttpError } from '../domain/http.js';
import type { ReconciliationAdminService } from '../services/reconciliation-admin.service.js';

export function createReconciliationController(service: ReconciliationAdminService, secret: string | undefined) {
  return {
    post: async (request: Request, response: Response) => {
      const key = z.uuid().safeParse(request.get('Idempotency-Key'));
      if (!key.success) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'A UUID Idempotency-Key header is required');
      const userId = authenticate(request.get('Authorization'), secret);
      if (Object.keys(request.query).length) throw new HttpError(400, 'INVALID_REQUEST', 'Query parameters are not supported');
      const saved = await service.accept(userId, key.data.toLowerCase(), request.body as unknown);
      response.status(saved.status).set('Content-Type', saved.contentType).send(saved.body);
    },
    get: async (request: Request, response: Response) => {
      const userId = authenticate(request.get('Authorization'), secret);
      response.json(await service.get(userId, String(request.params.id)));
    },
  };
}
