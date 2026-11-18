import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';

describe('application bootstrap and health', () => {
  it('creates independent apps without opening a network listener', () => {
    const database = { checkConnection: vi.fn().mockResolvedValue(undefined) };
    expect(createApp(database)).not.toBe(createApp(database));
    expect(database.checkConnection).not.toHaveBeenCalled();
  });

  it('reports liveness without querying PostgreSQL', async () => {
    const database = { checkConnection: vi.fn().mockRejectedValue(new Error('offline')) };
    const response = await request(createApp(database)).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(database.checkConnection).not.toHaveBeenCalled();
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('reports readiness after a successful database check', async () => {
    const database = { checkConnection: vi.fn().mockResolvedValue(undefined) };
    const response = await request(createApp(database)).get('/health/ready');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', database: 'up' });
    expect(database.checkConnection).toHaveBeenCalledOnce();
  });

  it('returns 503 without leaking database errors', async () => {
    const database = { checkConnection: vi.fn().mockRejectedValue(new Error('secret credentials')) };
    const response = await request(createApp(database)).get('/health/ready');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'unavailable', database: 'down' });
    expect(response.text).not.toContain('secret');
  });

  it('returns JSON for an unknown route', async () => {
    const app = createApp({ checkConnection: async () => {} });
    const response = await request(app).get('/missing');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Not found' });
  });

  it('keeps a health-only app independent of optional payment dependencies', async () => {
    const app = createApp({ checkConnection: async () => {} });
    for (const path of ['/transfers', '/internal/transfers']) {
      const response = await request(app).post(path).send({ amountPaise: '1000' });
      expect(response.status).toBe(404);
    }
  });
});
