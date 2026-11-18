import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import request, { type Response } from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { issueToken } from '../src/infrastructure/auth.js';
import { createPaymentService, requestFingerprint } from '../src/services/payment.service.js';
import type { TransferDatabase } from '../src/services/transfer.service.js';
import { getTestDatabaseUrl } from './database-url.js';
import { accountBalance, observeDatabase, transferFixture, transferTestContext, type TransferTestContext } from './support/transfer-fixtures.js';

describe.skipIf(!getTestDatabaseUrl())('authenticated HTTP payments and idempotency (real PostgreSQL)', () => {
  let context: TransferTestContext;
  const secret = randomBytes(32).toString('hex');
  beforeAll(async () => {
    context = await transferTestContext();
    await context.admin.query(`INSERT INTO public.accounts(kind, system_code, name, normal_side)
      VALUES ('system', 'cash_in', 'M3 test cash-in', 'debit'), ('system', 'cash_out', 'M3 test cash-out', 'debit')
      ON CONFLICT (system_code) DO NOTHING`);
  });
  afterAll(async () => { await context?.close(); });
  const token = (id: string) => issueToken(secret, id, Math.floor(Date.now() / 1000) + 300);
  const app = (database?: TransferDatabase) => createApp({ checkConnection: async () => {} }, {
    service: createPaymentService(database ?? context.api), secret,
  });
  const post = (application: ReturnType<typeof app>, user: string, key: string, body: object, path = '/transfers') =>
    request(application).post(path).set('Authorization', `Bearer ${token(user)}`).set('Idempotency-Key', key).send(body);
  const body = (fixture: Awaited<ReturnType<typeof transferFixture>>, amountPaise = '1000') => ({
    sourceAccountId: fixture.source, destinationAccountId: fixture.destinations[0]!, amountPaise,
  });
  async function counts(userId: string, key: string) {
    return (await context.admin.query<{ requests: string; transfers: string; entries: string; events: string }>(
      `SELECT (SELECT count(*)::text FROM public.idempotency_keys WHERE user_id=$1 AND key=$2) AS requests,
       count(DISTINCT t.id)::text AS transfers, count(DISTINCT e.id)::text AS entries, count(DISTINCT h.id)::text AS events
       FROM public.idempotency_keys k LEFT JOIN public.transfers t ON t.idempotency_key_id=k.id
       LEFT JOIN public.ledger_entries e ON e.transfer_id=t.id LEFT JOIN public.transfer_status_events h ON h.transfer_id=t.id
       WHERE k.user_id=$1 AND k.key=$2`, [userId, key],
    )).rows[0]!;
  }
  it('replays five sequential calls as the exact saved status, bytes and content type', async () => {
    const f = await transferFixture(context); const key = randomUUID(); const application = app();
    const responses: Response[] = [];
    for (let i = 0; i < 5; i++) responses.push(await post(application, f.owner, key, body(f)));
    expect(responses.every((r) => r.status === 201 && r.text === responses[0]!.text && r.headers['content-type'] === responses[0]!.headers['content-type'])).toBe(true);
    const stored = (await context.admin.query<{ response_body: Buffer }>('SELECT response_body FROM public.idempotency_keys WHERE user_id=$1 AND key=$2', [f.owner, key])).rows[0]!;
    expect(Buffer.from(responses[0]!.text)).toEqual(stored.response_body);
    expect(await counts(f.owner, key)).toEqual({ requests: '1', transfers: '1', entries: '2', events: '2' });
    expect(await accountBalance(context.api, f.source)).toBe('49000');
  });
  it('returns deterministic 409 with Retry-After for nine concurrent duplicates held before COMMIT, then replays', async () => {
    const f = await transferFixture(context); const key = randomUUID();
    let ready!: () => void; let release!: () => void;
    const held = new Promise<void>((resolve) => { ready = resolve; });
    const proceed = new Promise<void>((resolve) => { release = resolve; });
    const database = observeDatabase(context.api, async (event) => {
      if (event.phase === 'before' && event.sql === 'COMMIT') { ready(); await proceed; }
    });
    const application = app(database);
    const first = post(application, f.owner, key, body(f)).then((response) => response);
    try {
      await held;
      const duplicates = await Promise.all(Array.from({ length: 9 }, () => post(application, f.owner, key, body(f))));
      expect(duplicates.map((r) => r.status)).toEqual(Array(9).fill(409));
      expect(duplicates.every((r) => r.body.code === 'REQUEST_IN_PROGRESS' && r.headers['retry-after'] === '1')).toBe(true);
    } finally { release(); }
    const completed = await first;
    expect(completed.status).toBe(201);
    const replay = await post(app(), f.owner, key, body(f));
    expect(replay.status).toBe(201); expect(replay.text).toBe(completed.text);
    expect(await counts(f.owner, key)).toEqual({ requests: '1', transfers: '1', entries: '2', events: '2' });
  });
  it('also handles an uncoordinated ten-request burst with only 201 replay or 409 in progress', async () => {
    const f = await transferFixture(context); const key = randomUUID(); const application = app();
    const responses = await Promise.all(Array.from({ length: 10 }, () => post(application, f.owner, key, body(f))));
    expect(responses.every((r) => [201, 409].includes(r.status))).toBe(true);
    expect(responses.some((r) => r.status === 201)).toBe(true);
    expect(new Set(responses.filter((r) => r.status === 201).map((r) => r.text)).size).toBe(1);
    expect((await counts(f.owner, key)).entries).toBe('2');
  });
  it('rejects changed amount and different endpoint with 422 without moving money', async () => {
    const f = await transferFixture(context); const key = randomUUID(); const application = app();
    expect((await post(application, f.owner, key, body(f))).status).toBe(201);
    expect((await post(application, f.owner, key, body(f, '2000'))).status).toBe(422);
    expect((await post(application, f.owner, key, { accountId: f.source, amountPaise: '1000' }, '/transfers/withdraw')).status).toBe(422);
    expect(await accountBalance(context.api, f.source)).toBe('49000');
  });
  it('canonicalizes property order, ignores UUID casing, and distinguishes absent description from empty text', async () => {
    const f = await transferFixture(context); const key = randomUUID(); const application = app();
    const first = await post(application, f.owner, key, body(f));
    const replay = await post(application, f.owner, key.toUpperCase(), { amountPaise: '1000', destinationAccountId: f.destinations[0], sourceAccountId: f.source });
    expect(replay.text).toBe(first.text); expect(replay.status).toBe(201);
    expect((await post(application, f.owner, key, { ...body(f), description: '' })).status).toBe(422);
  });
  it('scopes a UUID to each authenticated user and permits distinct keys', async () => {
    const a = await transferFixture(context); const b = await transferFixture(context); const key = randomUUID(); const application = app();
    expect((await post(application, a.owner, key, body(a))).status).toBe(201);
    expect((await post(application, b.owner, key, body(b))).status).toBe(201);
    expect((await post(application, a.owner, randomUUID(), body(a))).status).toBe(201);
    expect(await accountBalance(context.api, a.source)).toBe('48000');
  });
  it('requires UUID keys on every public POST', async () => {
    const f = await transferFixture(context);
    for (const path of ['/transfers', '/transfers/topup', '/transfers/withdraw']) {
      for (const key of [undefined, 'invalid', '00000000-0000-0000-0000-000000000001']) {
        const call = request(app()).post(path).set('Authorization', `Bearer ${token(f.owner)}`);
        if (key) call.set('Idempotency-Key', key);
        expect((await call.send(body(f))).status).toBe(400);
      }
    }
  });
  it('rejects missing, forged and expired tokens and arbitrary user headers', async () => {
    const f = await transferFixture(context);
    for (const authorization of ['', `Bearer ${issueToken(randomBytes(32).toString('hex'), f.owner, 9999999999)}`, `Bearer ${issueToken(secret, f.owner, 1)}`]) {
      const result = await request(app()).post('/transfers').set('Idempotency-Key', randomUUID()).set('Authorization', authorization).set('X-User-Id', f.owner).send(body(f));
      expect(result.status).toBe(401);
    }
    expect((await post(app(), f.owner, randomUUID(), { ...body(f), principalUserId: f.administrator })).status).toBe(400);
  });
  it('caches validation errors and insufficient funds; changing the request needs a new key', async () => {
    const f = await transferFixture(context); const application = app();
    for (const invalid of [body(f, '0'), body(f, '1.5'), body(f, '9223372036854775808'), { ...body(f), amountPaise: 1000 }, { ...body(f), extra: true }, body(f, '60000')]) {
      const key = randomUUID();
      const first = await post(application, f.owner, key, invalid);
      expect(first.status).toBe(invalid.amountPaise === '60000' ? 409 : 400);
      const replay = await post(application, f.owner, key, invalid);
      expect(replay.status).toBe(first.status); expect(replay.text).toBe(first.text);
      expect(await counts(f.owner, key)).toEqual({ requests: '1', transfers: '0', entries: '0', events: '0' });
    }
    expect(await accountBalance(context.api, f.source)).toBe('50000');
  });
  it('denies unauthorized debits and limits GET to participants or administrators', async () => {
    const f = await transferFixture(context); const other = await transferFixture(context); const application = app();
    expect((await post(application, f.recipient, randomUUID(), body(f))).status).toBe(403);
    const created = await post(application, f.owner, randomUUID(), body(f));
    for (const user of [f.owner, f.recipient, f.administrator]) {
      const details = await request(application).get(`/transfers/${created.body.id}`).set('Authorization', `Bearer ${token(user)}`);
      expect(details.status).toBe(200); expect(details.body.ledgerEntries).toHaveLength(2);
      expect(details.body.statusHistory.map((e: { toStatus: string }) => e.toStatus)).toEqual(['pending', 'posted']);
      expect(details.body.statusHistory.map((e: { sequenceNumber: string }) => e.sequenceNumber)).toEqual(['0', '1']);
    }
    expect((await request(application).get(`/transfers/${created.body.id}`).set('Authorization', `Bearer ${token(other.owner)}`)).status).toBe(404);
    expect((await request(application).get(`/transfers/${created.body.id}`)).status).toBe(401);
  });
  it('posts administrator cash-in and owner cash-out using designated system accounts', async () => {
    const f = await transferFixture(context); const application = app(); const data = { accountId: f.source, amountPaise: '1000' };
    expect((await post(application, f.owner, randomUUID(), data, '/transfers/topup')).status).toBe(403);
    const key = randomUUID();
    const topup = await post(application, f.administrator, key, data, '/transfers/topup');
    expect(topup.status).toBe(201);
    expect((await post(application, f.administrator, key, data, '/transfers/topup')).text).toBe(topup.text);
    const withdrawal = await post(application, f.owner, randomUUID(), data, '/transfers/withdraw');
    expect(withdrawal.status).toBe(201); expect(await accountBalance(context.api, f.source)).toBe('50000');
    expect((await post(application, f.recipient, randomUUID(), data, '/transfers/withdraw')).status).toBe(403);
    expect((await post(application, f.owner, randomUUID(), { ...body(f), destinationAccountId: f.system })).status).toBe(400);
  });
  it('serializes money beyond Number.MAX_SAFE_INTEGER without precision loss', async () => {
    const f = await transferFixture(context, '9007199254740993');
    const result = await post(app(), f.owner, randomUUID(), body(f, '9007199254740993'));
    expect(result.status).toBe(201); expect(result.body.amountPaise).toBe('9007199254740993');
    const detail = await request(app()).get(`/transfers/${result.body.id}`).set('Authorization', `Bearer ${token(f.owner)}`);
    expect(detail.body.amountPaise).toBe('9007199254740993');
    expect(detail.body.ledgerEntries.every((e: { amountPaise: string }) => e.amountPaise === '9007199254740993')).toBe(true);
  });
  it('rolls back the reservation, ledger, balance and audit after an injected SQL-path failure', async () => {
    const f = await transferFixture(context); const key = randomUUID(); let injected = false;
    const database = observeDatabase(context.api, (event) => {
      if (!injected && event.phase === 'after' && event.sql.startsWith('INSERT INTO public.ledger_entries')) { injected = true; throw new Error('Injected after real ledger INSERT'); }
    });
    expect((await post(app(database), f.owner, key, body(f))).status).toBe(500);
    expect(await counts(f.owner, key)).toEqual({ requests: '0', transfers: '0', entries: '0', events: '0' });
    expect(await accountBalance(context.api, f.source)).toBe('50000');
    expect((await post(app(), f.owner, key, body(f))).status).toBe(201);
  });
  it('recovers an unknown COMMIT outcome after the real commit succeeded, replaying undelivered original bytes', async () => {
    const f = await transferFixture(context); const key = randomUUID();
    const database = observeDatabase(context.api, (event) => {
      if (event.phase === 'after' && event.sql === 'COMMIT') throw new Error('Simulated lost COMMIT acknowledgement');
    });
    const uncertain = await post(app(database), f.owner, key, body(f));
    expect(uncertain.status).toBe(503); expect(uncertain.body.code).toBe('COMMIT_OUTCOME_UNKNOWN');
    const replay = await post(app(), f.owner, key, body(f)); expect(replay.status).toBe(201);
    const stored = (await context.admin.query<{ response_body: Buffer }>('SELECT response_body FROM public.idempotency_keys WHERE user_id=$1 AND key=$2', [f.owner, key])).rows[0]!;
    expect(Buffer.from(replay.text)).toEqual(stored.response_body);
    expect(await counts(f.owner, key)).toEqual({ requests: '1', transfers: '1', entries: '2', events: '2' });
  });
  it('retries with the same key when COMMIT never reached the database', async () => {
    const f = await transferFixture(context); const key = randomUUID();
    const database = observeDatabase(context.api, (event) => { if (event.phase === 'before' && event.sql === 'COMMIT') throw new Error('Connection lost before COMMIT'); });
    expect((await post(app(database), f.owner, key, body(f))).status).toBe(503);
    expect((await counts(f.owner, key)).requests).toBe('0');
    expect((await post(app(), f.owner, key, body(f))).status).toBe(201);
    expect((await counts(f.owner, key)).entries).toBe('2');
  });
  it('replays a completed response even after the source balance has been spent', async () => {
    const f = await transferFixture(context); const key = randomUUID(); const application = app();
    const first = await post(application, f.owner, key, body(f));
    expect((await post(application, f.owner, randomUUID(), body(f, '49000'))).status).toBe(201);
    expect(await accountBalance(context.api, f.source)).toBe('0');
    const replay = await post(application, f.owner, key, body(f));
    expect(replay.status).toBe(201); expect(replay.text).toBe(first.text);
  });
  it('bounds a unique-key wait from a noncooperating writer and subsequently replays literal stored bytes', async () => {
    const f = await transferFixture(context); const key = randomUUID(); const client = await context.api.connect();
    const literal = Buffer.from('{ "error" : "earlier validation" , "code" : "INVALID_REQUEST" }\n');
    try {
      await client.query('BEGIN');
      const claim = (await client.query<{ id: string }>(
        "INSERT INTO public.idempotency_keys(user_id,key,request_hash,path) VALUES ($1,$2,$3,'/transfers') RETURNING id",
        [f.owner, key, requestFingerprint(f.owner, '/transfers', body(f))],
      )).rows[0]!;
      const started = Date.now();
      const blocked = await post(app(), f.owner, key, body(f));
      expect(blocked.status).toBe(409); expect(blocked.body.code).toBe('REQUEST_BUSY');
      expect(Date.now() - started).toBeLessThan(5000);
      await client.query(`UPDATE public.idempotency_keys SET status='completed',response_status_code=400,
        response_body=$2,response_content_type='application/json; charset=utf-8' WHERE id=$1`, [claim.id, literal]);
      await client.query('COMMIT');
      const replay = await post(app(), f.owner, key, body(f));
      expect(replay.status).toBe(400); expect(Buffer.from(replay.text)).toEqual(literal);
      expect((await counts(f.owner, key)).transfers).toBe('0');
    } finally { await client.query('ROLLBACK'); client.release(); }
  });
  it('rejects disabled users even when they possess a valid signed token', async () => {
    const f = await transferFixture(context);
    await context.admin.query("UPDATE public.users SET status='disabled' WHERE id=$1", [f.owner]);
    expect((await post(app(), f.owner, randomUUID(), body(f))).status).toBe(401);
  });
  it('rolls back a saved response if the transaction fails before COMMIT', async () => {
    const f = await transferFixture(context); const key = randomUUID();
    const database = observeDatabase(context.api, (event) => {
      if (event.phase === 'after' && event.sql.startsWith('UPDATE public.idempotency_keys SET')) throw new Error('Response saved but connection failed');
    });
    expect((await post(app(database), f.owner, key, body(f))).status).toBe(500);
    expect(await counts(f.owner, key)).toEqual({ requests: '0', transfers: '0', entries: '0', events: '0' });
    expect(await accountBalance(context.api, f.source)).toBe('50000');
  });
  it('replays after an HTTP client disconnects after COMMIT but before response delivery', async () => {
    const f = await transferFixture(context); const key = randomUUID();
    let committed!: () => void; let release!: () => void;
    const ready = new Promise<void>((resolve) => { committed = resolve; });
    const proceed = new Promise<void>((resolve) => { release = resolve; });
    const database = observeDatabase(context.api, async (event) => {
      if (event.phase === 'after' && event.sql === 'COMMIT') { committed(); await proceed; }
    });
    const server = app(database).listen(0, '127.0.0.1');
    const controller = new AbortController();
    try {
      await once(server, 'listening');
      const address = server.address() as AddressInfo;
      const pending = fetch(`http://127.0.0.1:${address.port}/transfers`, {
        method: 'POST', headers: { Authorization: `Bearer ${token(f.owner)}`, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body(f)), signal: controller.signal,
      }).then(() => 'delivered', () => 'disconnected');
      await ready;
      controller.abort();
      expect(await pending).toBe('disconnected');
      release();
      const replay = await post(app(), f.owner, key, body(f));
      expect(replay.status).toBe(201);
      expect(await counts(f.owner, key)).toEqual({ requests: '1', transfers: '1', entries: '2', events: '2' });
    } finally {
      release(); controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
