import type { Request, Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../domain/http.js';
import { authenticate } from '../infrastructure/auth.js';
import type { PaymentPath, PaymentService } from '../services/payment.service.js';

export function createPaymentController(service: PaymentService, secret: string | undefined) {
  return {
    post: (path: PaymentPath) => async (request: Request, response: Response) => {
      const key = z.uuid().safeParse(request.get('Idempotency-Key'));
      if (!key.success) throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'A UUID Idempotency-Key header is required');
      const userId = authenticate(request.get('Authorization'), secret);
      if (Object.keys(request.query).length) throw new HttpError(400, 'INVALID_REQUEST', 'Query parameters are not supported');
      const saved = await service.post(userId, key.data.toLowerCase(), path, request.body as unknown);
      if (saved.status === 401) response.set('WWW-Authenticate', 'Bearer');
      // Buffer avoids JSON regeneration. Set explicit type before Express can infer it.
      response.status(saved.status).set('Content-Type', saved.contentType).send(saved.body);
    },
    get: async (request: Request, response: Response) => {
      const userId = authenticate(request.get('Authorization'), secret);
      response.json(await service.get(userId, String(request.params.id)));
    },
  };
}
