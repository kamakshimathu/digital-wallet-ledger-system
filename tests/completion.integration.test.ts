import {randomUUID} from 'node:crypto';
import request from 'supertest';
import {afterEach,describe,expect,it} from 'vitest';
import {createApp} from '../src/app.js';
import {issueToken} from '../src/infrastructure/auth.js';
import {createAccountService} from '../src/services/account.service.js';
import {createReversalService} from '../src/services/reversal.service.js';
import {createPaymentService} from '../src/services/payment.service.js';
import {createTransferService} from '../src/services/transfer.service.js';
import {createFraudEvaluator} from '../src/services/fraud.service.js';
import {getTestDatabaseUrl} from './database-url.js';
import {isolatedReconciliationFixture,type ReconciliationFixture} from './support/reconciliation-fixtures.js';
import {createTestAccount,observeDatabase} from './support/transfer-fixtures.js';
import type {TransferDatabase} from '../src/services/transfer.service.js';

describe.skipIf(!getTestDatabaseUrl())('Phase 6 mandatory API completion on real PostgreSQL',()=>{
  const fixtures:ReconciliationFixture[]=[];const secret=randomUUID()+randomUUID();
  afterEach(async()=>{await Promise.all(fixtures.splice(0).map((f)=>f.close()));});
  async function fixture(){const f=await isolatedReconciliationFixture(1);fixtures.push(f);return f;}
  function app(f:ReconciliationFixture,database:TransferDatabase=f.api){return createApp({checkConnection:async()=>{}},
    {service:createPaymentService(f.api,createFraudEvaluator()),secret},undefined,undefined,
    {accounts:createAccountService(f.api),reversals:createReversalService(database),secret});}
  const auth=(user:string)=>`Bearer ${issueToken(secret,user,Math.floor(Date.now()/1000)+600)}`;
  const post=(f:ReconciliationFixture,path:string,body:object,user=f.administrator,key=randomUUID(),database?:TransferDatabase)=>
    request(app(f,database)).post(path).set('Authorization',auth(user)).set('Idempotency-Key',key).send(body);
  const get=(f:ReconciliationFixture,path:string,user=f.owner)=>request(app(f)).get(path).set('Authorization',auth(user));
  async function payment(f:ReconciliationFixture){return createTransferService(f.api).transfer({requestId:randomUUID(),principalUserId:f.owner,sourceAccountId:f.wallet,destinationAccountId:f.spare,amountPaise:'25'});}
  async function balance(f:ReconciliationFixture,id:string){return (await f.api.query<{balance_paise:string}>('SELECT balance_paise FROM public.accounts WHERE id=$1',[id])).rows[0]!.balance_paise;}

  it('registers a user in the authenticated provisioner scope and replays the exact response',async()=>{
    const f=await fixture();const key=randomUUID();const body={email:'NEW@example.invalid',displayName:'New user'};
    const first=await post(f,'/users',body,f.administrator,key);expect(first.status).toBe(201);expect(first.body).toMatchObject({email:'new@example.invalid',displayName:'New user',role:'user'});
    const replay=await post(f,'/users',body,f.administrator,key);expect(replay.status).toBe(201);expect(replay.text).toBe(first.text);
    expect((await post(f,'/users',{...body,displayName:'Changed'},f.administrator,key)).status).toBe(422);
    expect((await post(f,'/users',body)).body.code).toBe('EMAIL_EXISTS');
    expect((await f.api.query('SELECT count(*)::text AS count FROM public.users WHERE email=$1',['new@example.invalid'])).rows[0]!.count).toBe('1');
  });
  it('denies anonymous/ordinary creation and role injection; validates UUID on every new POST',async()=>{
    const f=await fixture();const body={email:'another@example.invalid',displayName:'Another'};
    expect((await post(f,'/users',body,f.owner)).status).toBe(403);
    expect((await request(app(f)).post('/users').set('Idempotency-Key',randomUUID()).send(body)).status).toBe(401);
    expect((await post(f,'/users',{...body,role:'admin'})).status).toBe(400);
    for(const path of ['/users',`/users/${f.owner}/wallets`,'/transfers/1/reverse']) {
      for(const key of [undefined,'not-a-uuid']){
        const call=request(app(f)).post(path).set('Authorization',auth(f.administrator));if(key)call.set('Idempotency-Key',key);
        expect((await call.send({})).status).toBe(400);
      }
    }
  });
  it('allows multiple zero-opening INR wallets for the owner or provisioner with exact replay',async()=>{
    const f=await fixture();const key=randomUUID();const body={name:'Savings',currency:'INR'};
    const first=await post(f,`/users/${f.owner}/wallets`,body,f.owner,key);expect(first.status).toBe(201);expect(first.body.balancePaise).toBe('0');
    expect((await post(f,`/users/${f.owner}/wallets`,body,f.owner,key)).text).toBe(first.text);
    expect((await post(f,`/users/${f.owner}/wallets`,{name:'Travel'})).status).toBe(201);
    expect((await get(f,`/wallets/${first.body.id}/balance`)).body).toEqual({walletId:first.body.id,currency:'INR',balancePaise:'0'});
    expect((await get(f,`/wallets/${first.body.id}/statement`)).body.entries).toEqual([]);
    expect((await post(f,`/users/${f.owner}/wallets`,{name:'Bad',balancePaise:'100'})).status).toBe(400);
    expect((await post(f,`/users/${f.owner}/wallets`,{name:'Bad',currency:'USD'})).status).toBe(400);
  });
  it('enforces wallet ownership independently in the query layer',async()=>{
    const f=await fixture();const registered=await post(f,'/users',{email:'outsider@example.invalid',displayName:'Outsider'});const outsider=registered.body.id as string;
    expect((await post(f,`/users/${f.owner}/wallets`,{name:'Unauthorized'},outsider)).status).toBe(403);
    expect((await get(f,`/wallets/${f.wallet}/balance`,outsider)).status).toBe(404);
    expect((await get(f,`/wallets/${f.wallet}/statement`,outsider)).status).toBe(404);
    expect((await get(f,`/wallets/${f.wallet}/balance`,f.administrator)).status).toBe(200);
    expect((await get(f,`/wallets/${f.system}/balance`)).status).toBe(404);
    expect((await get(f,'/wallets/1.5/balance')).status).toBe(400);
  });
  it('orders statements by created_at DESC, id DESC with validated LIMIT/OFFSET',async()=>{
    const f=await fixture();await payment(f);await payment(f);await payment(f);
    await f.corrupt(async(client)=>{await client.query("UPDATE public.ledger_entries SET created_at='2026-01-01T00:00:00Z' WHERE account_id=$1",[f.wallet]);});
    const all=await get(f,`/wallets/${f.wallet}/statement?limit=100&offset=0`);expect(all.status).toBe(200);
    const ids=all.body.entries.map((entry:{id:string})=>entry.id) as string[];
    expect(ids).toEqual([...ids].sort((a,b)=>BigInt(a)>BigInt(b)?-1:1));
    const page=await get(f,`/wallets/${f.wallet}/statement?limit=2&offset=1`);expect(page.body.entries).toEqual(all.body.entries.slice(1,3));
    expect((await get(f,`/wallets/${f.wallet}/statement?limit=2&offset=100000`)).body.entries).toEqual([]);
    for(const query of ['limit=0','limit=101','offset=-1','offset=1.5','offset=1000001','unknown=1'])expect((await get(f,`/wallets/${f.wallet}/statement?${query}`)).status).toBe(400);
  });
  it('serializes BIGINT balance and statement money without Number conversion',async()=>{
    const f=await fixture();await createTransferService(f.api).transfer({requestId:randomUUID(),principalUserId:f.administrator,sourceAccountId:f.system,destinationAccountId:f.wallet,amountPaise:'9007199254740993'});
    expect((await get(f,`/wallets/${f.wallet}/balance`)).body.balancePaise).toBe('9007199254741093');
    expect((await get(f,`/wallets/${f.wallet}/statement`)).body.entries[0].amountPaise).toBe('9007199254740993');
  });
  it('creates an immutable full reversal with audit history and exact idempotent replay',async()=>{
    const f=await fixture();const original=await payment(f);const before=(await f.api.query('SELECT id,account_id,direction,amount_paise FROM public.ledger_entries WHERE transfer_id=$1 ORDER BY id',[original.id])).rows;
    const key=randomUUID();const path=`/transfers/${original.id}/reverse`;const body={reason:'Approved full refund'};
    const first=await post(f,path,body,f.administrator,key);expect(first.status).toBe(201);expect(first.body).toMatchObject({status:'posted',kind:'reversal',reversalOfTransferId:original.id});
    expect((await post(f,path,body,f.administrator,key)).text).toBe(first.text);
    expect(await balance(f,f.wallet)).toBe('100');expect(await balance(f,f.spare)).toBe('0');
    expect((await f.api.query('SELECT id,account_id,direction,amount_paise FROM public.ledger_entries WHERE transfer_id=$1 ORDER BY id',[original.id])).rows).toEqual(before);
    expect((await f.api.query('SELECT to_status FROM public.transfer_status_events WHERE transfer_id=$1 ORDER BY sequence_number',[first.body.id])).rows.map((r)=>r.to_status)).toEqual(['pending','posted']);
    expect((await post(f,path,body)).body.code).toBe('ALREADY_REVERSED');
  });
  it('reverses every leg of an original four-entry posting',async()=>{
    const f=await fixture();const client=await f.api.connect();let other:string;
    try{other=await createTestAccount(client,f.owner);}finally{client.release();}
    const original=await createTransferService(f.api).transfer({requestId:randomUUID(),principalUserId:f.administrator,sourceAccountId:f.wallet,destinationAccountId:f.spare,amountPaise:'20',entries:[
      {accountId:f.wallet,direction:'debit',amountPaise:'20'},{accountId:f.spare,direction:'credit',amountPaise:'20'},
      {accountId:f.system,direction:'debit',amountPaise:'5'},{accountId:other!,direction:'credit',amountPaise:'5'},
    ]});
    const result=await post(f,`/transfers/${original.id}/reverse`,{reason:'Compensate all legs'});expect(result.status).toBe(201);
    expect((await f.api.query('SELECT count(*)::text AS count FROM public.ledger_entries WHERE transfer_id=$1',[result.body.id])).rows[0]!.count).toBe('4');
    expect(await balance(f,other!)).toBe('0');expect(await balance(f,f.wallet)).toBe('100');
  });
  it('denies unauthorized reversals, reversal-of-reversal and nonposted parents',async()=>{
    const f=await fixture();const original=await payment(f);const path=`/transfers/${original.id}/reverse`;
    expect((await post(f,path,{reason:'Sender cannot unilaterally debit a recipient'},f.owner)).status).toBe(403);
    const reversed=await post(f,path,{reason:'Administrator approved'});expect(reversed.status).toBe(201);
    expect((await post(f,`/transfers/${reversed.body.id}/reverse`,{reason:'Invalid repeat'})).body.code).toBe('INVALID_REVERSAL');
    expect((await post(f,'/transfers/999999999/reverse',{reason:'Missing'})).status).toBe(404);
    expect((await post(f,path,{})).status).toBe(400);
    for(let i=0;i<5;i++)await createTransferService(f.api).transfer({requestId:randomUUID(),principalUserId:f.owner,sourceAccountId:f.wallet,destinationAccountId:f.spare,amountPaise:'10'});
    const held=await post(f,'/transfers',{sourceAccountId:f.wallet,destinationAccountId:f.spare,amountPaise:'10'});expect(held.status).toBe(202);
    expect((await post(f,`/transfers/${held.body.id}/reverse`,{reason:'Held payments cannot be reversed'})).body.code).toBe('INVALID_REVERSAL');
  });
  it('rejects insufficient recipient funds without changing original history',async()=>{
    const f=await fixture();const original=await payment(f);
    await createTransferService(f.api).transfer({requestId:randomUUID(),principalUserId:f.owner,sourceAccountId:f.spare,destinationAccountId:f.wallet,amountPaise:'25'});
    const result=await post(f,`/transfers/${original.id}/reverse`,{reason:'Funds already spent'});expect(result.status).toBe(409);expect(result.body.code).toBe('INSUFFICIENT_FUNDS');
    expect((await f.api.query('SELECT count(*)::text AS count FROM public.transfers WHERE reversal_of_transfer_id=$1',[original.id])).rows[0]!.count).toBe('0');
  });
  it('allows exactly one successful full reversal among racing keys',async()=>{
    const f=await fixture();const original=await payment(f);const path=`/transfers/${original.id}/reverse`;
    const results=await Promise.all(Array.from({length:6},()=>post(f,path,{reason:'Concurrent refund'})));
    expect(results.filter((r)=>r.status===201)).toHaveLength(1);expect(results.filter((r)=>r.status===409)).toHaveLength(5);
    expect((await f.api.query('SELECT count(*)::text AS count FROM public.transfers WHERE reversal_of_transfer_id=$1',[original.id])).rows[0]!.count).toBe('1');
  });
  it('rolls back reversal entries, balances, audit and key after a real insert fails',async()=>{
    const f=await fixture();const original=await payment(f);const key=randomUUID();let fault=false;
    const observed=observeDatabase(f.api,(e)=>{if(!fault&&e.phase==='after'&&e.sql.startsWith('INSERT INTO public.ledger_entries')){fault=true;throw new Error('Injected reversal failure');}});
    expect((await post(f,`/transfers/${original.id}/reverse`,{reason:'Atomic rollback'},f.administrator,key,observed)).status).toBe(500);
    expect(await balance(f,f.wallet)).toBe('75');expect(await balance(f,f.spare)).toBe('25');
    expect((await f.api.query('SELECT count(*)::text AS count FROM public.transfers WHERE reversal_of_transfer_id=$1',[original.id])).rows[0]!.count).toBe('0');
    expect((await post(f,`/transfers/${original.id}/reverse`,{reason:'Atomic rollback'},f.administrator,key)).status).toBe(201);
  });
});
