import { z } from 'zod';
import { HttpError, jsonResponse, type SavedResponse } from '../domain/http.js';
import { positiveInteger } from '../domain/transfer.js';
import { findPrincipal } from '../repositories/transfer.repository.js';
import { findRequest, reserveRequest, saveResponse, tryRequestLock } from '../repositories/payment.repository.js';
import { insertReport, lockReconciliation, pendingReport, readReport } from '../repositories/reconciliation.repository.js';
import { requestFingerprint } from './payment.service.js';
import type { TransferDatabase } from './transfer.service.js';

export function createReconciliationAdminService(database: TransferDatabase) {
  return {
    async accept(userId: string, key: string, body: unknown): Promise<SavedResponse> {
      const hash = requestFingerprint(userId, '/admin/reconciliation/run', body);
      const client = await database.connect();
      let committing = false;
      let destroy: Error | undefined;
      try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '1s'");
        const principal = await findPrincipal(client, userId);
        if (!principal || principal.status !== 'active') throw new HttpError(401, 'UNAUTHORIZED', 'An active user is required');
        if (principal.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Administrator access is required');
        if (!await tryRequestLock(client, userId, key)) throw new HttpError(409, 'REQUEST_IN_PROGRESS', 'Request is running; retry with the same key');
        const existing = await findRequest(client, userId, key);
        if (existing) {
          if (existing.request_hash !== hash) throw new HttpError(422, 'IDEMPOTENCY_MISMATCH', 'Key was used for a different request');
          if (existing.status !== 'completed') throw new HttpError(409, 'REQUEST_IN_PROGRESS', 'Request is running; retry with the same key');
          await client.query('ROLLBACK');
          return { status: existing.response_status_code, body: existing.response_body, contentType: existing.response_content_type };
        }
        const requestId = await reserveRequest(client, userId, key, hash, '/admin/reconciliation/run');
        let response: SavedResponse;
        if (!z.object({}).strict().safeParse(body).success) {
          response = jsonResponse(400, { error: 'Expected an empty JSON object', code: 'INVALID_REQUEST' });
        } else {
          const job = await lockReconciliation(client);
          if (!job) throw new HttpError(503, 'JOB_UNAVAILABLE', 'Reconciliation job is not provisioned');
          if (await pendingReport(client, job.id)) throw new HttpError(409, 'RECONCILIATION_BUSY', 'A reconciliation run is already accepted or running');
          const report = await insertReport(client, job.id);
          response = jsonResponse(202, { reportId: report.id, status: 'accepted', statusUrl: `/admin/reconciliation/runs/${report.id}` });
        }
        await saveResponse(client, requestId, response);
        committing = true;
        await client.query('COMMIT');
        return response;
      } catch (error) {
        if (committing) destroy = new Error('Unknown admission COMMIT outcome');
        try { await client.query('ROLLBACK'); }
        catch (failure) { destroy = failure instanceof Error ? failure : new Error('Rollback failed'); }
        if (committing) throw new HttpError(503, 'COMMIT_OUTCOME_UNKNOWN', 'Admission outcome uncertain; retry the identical request with the same key');
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        if (code === '55P03') throw new HttpError(409, 'RECONCILIATION_BUSY', 'A reconciliation run or admission holds the job lock');
        if (code === '23505') throw new HttpError(409, 'REQUEST_BUSY', 'Retry the identical request with the same key');
        throw error;
      } finally { client.release(destroy); }
    },
    async get(userId: string, id: string) {
      if (!positiveInteger.safeParse(id).success) throw new HttpError(400, 'INVALID_REQUEST', 'Expected a positive BIGINT report ID');
      const client = await database.connect();
      try {
        const principal = await findPrincipal(client, userId);
        if (!principal || principal.status !== 'active') throw new HttpError(401, 'UNAUTHORIZED', 'An active user is required');
        if (principal.role !== 'admin') throw new HttpError(403, 'FORBIDDEN', 'Administrator access is required');
        const report = await readReport(client, id);
        if (!report) throw new HttpError(404, 'NOT_FOUND', 'Report not found');
        return report;
      } finally { client.release(); }
    },
  };
}
export type ReconciliationAdminService = ReturnType<typeof createReconciliationAdminService>;
