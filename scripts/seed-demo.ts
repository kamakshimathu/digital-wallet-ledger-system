import 'dotenv/config';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {createPool} from '../src/infrastructure/database/pool.js';
import {runMigrations} from '../src/infrastructure/database/migrations.js';

const seed=Number(process.env.DEMO_RANDOM_SEED??20261118);
if(!Number.isSafeInteger(seed)||seed<1||seed>2147483646)throw new Error('DEMO_RANDOM_SEED must be 1..2147483646');
const base=process.env.SEED_ADMIN_DATABASE_URL??process.env.MIGRATION_DATABASE_URL;
if(!base)throw new Error('Provide a trusted SEED_ADMIN_DATABASE_URL or MIGRATION_DATABASE_URL');
// Always create a NEW separate database. There is no truncate/reset/overwrite path.
const name=`wallet_demo_${seed}_${randomUUID().replaceAll('-','').slice(0,8)}`;
const control=createPool(base,1);
try{await control.query(`CREATE DATABASE "${name}"`);}finally{await control.end();}
const url=new URL(base);url.pathname=`/${name}`;
const pool=createPool(url.toString(),1);await runMigrations(pool);
// Demo uses normal fixed restricted logins, already provisioned by Compose. Never rotate them here.
const client=await pool.connect();
client.on('notice',(notice)=>{if(notice.message?.startsWith('Protected seed progress:'))console.log(notice.message);});
const started=Date.now();
try {
  await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='0'");
  await client.query('SELECT pg_advisory_xact_lock($1)',[170019]);
  const present=(await client.query<{count:string}>('SELECT count(*)::text AS count FROM public.users')).rows[0]!;
  if(present.count!=='0')throw new Error('Refusing to seed a nonempty database');
  await client.query(`SELECT set_config('wallet.demo_seed',$1,true)`,[String(seed)]);
  console.log(`Seeding ${name}: 1000 users, 2000 zero-opening wallets, 100000 protected transfers; random seed ${seed}`);
  await client.query(`DO $seed$
  DECLARE admin_id bigint; cash_id bigint; user_id bigint; wallet_id bigint; key_id bigint; transfer_id bigint;
    source_id bigint; destination_id bigint; wallets bigint[]; random_state bigint:=current_setting('wallet.demo_seed')::bigint;
    at_time timestamptz; n integer; destination_index integer; response bytea;
  BEGIN
    INSERT INTO public.users(email,display_name,role) VALUES ('admin@demo.invalid','Demo provisioner','admin') RETURNING id INTO admin_id;
    INSERT INTO public.users(email,display_name) SELECT 'user'||generated.value||'@demo.invalid','Demo User '||generated.value FROM generate_series(2,1000) AS generated(value);
    INSERT INTO public.accounts(owner_user_id,kind,name) SELECT id,'user_wallet','Primary wallet' FROM public.users ORDER BY id;
    INSERT INTO public.accounts(owner_user_id,kind,name) SELECT id,'user_wallet','Secondary wallet' FROM public.users ORDER BY id;
    SELECT array_agg(id ORDER BY id) INTO wallets FROM public.accounts WHERE kind='user_wallet';
    INSERT INTO public.accounts(kind,system_code,name,normal_side) VALUES ('system','cash_in','Demo cash-in','debit') RETURNING id INTO cash_id;
    INSERT INTO public.accounts(kind,system_code,name,normal_side) VALUES ('system','cash_out','Demo cash-out','debit');
    -- Ascending account order before any transfer FK reference. One isolated seed writer.
    PERFORM id FROM public.accounts ORDER BY id FOR UPDATE;
    FOR n IN 1..100000 LOOP
      IF n<=2000 THEN source_id:=cash_id;destination_id:=wallets[n];at_time:='2026-01-01 00:00:00+00'::timestamptz;
      ELSE
        source_id:=wallets[((n-2001)%2000)+1];
        random_state:=(random_state*48271)%2147483647;
        destination_index:=(((n-2001)%2000)+1+(random_state%1999)::integer)%2000+1;
        destination_id:=wallets[destination_index];
        at_time:='2026-01-01 01:00:00+00'::timestamptz+make_interval(secs=>((n-2001)/2000)*720);
      END IF;
      SELECT owner_user_id INTO user_id FROM public.accounts WHERE id=source_id;
      user_id:=coalesce(user_id,admin_id);
      INSERT INTO public.idempotency_keys(user_id,key,request_hash,path)
        VALUES (user_id,md5('seed-'||random_state||'-'||n)::uuid,
          encode(sha256(convert_to('demo-v1:'||current_setting('wallet.demo_seed')||':'||n,'UTF8')),'hex'),'/demo/historical-posting') RETURNING id INTO key_id;
      INSERT INTO public.transfers(requested_by_user_id,idempotency_key_id,source_account_id,destination_account_id,
        amount_paise,actor_user_id,actor_kind,created_at)
        VALUES(user_id,key_id,source_id,destination_id,CASE WHEN n<=2000 THEN 1000000 ELSE 100 END,user_id,
          CASE WHEN user_id=admin_id THEN 'admin' ELSE 'user' END,at_time) RETURNING id INTO transfer_id;
      INSERT INTO public.ledger_entries(transfer_id,account_id,direction,amount_paise,created_at)
        VALUES(transfer_id,source_id,'debit',CASE WHEN n<=2000 THEN 1000000 ELSE 100 END,at_time),
          (transfer_id,destination_id,'credit',CASE WHEN n<=2000 THEN 1000000 ELSE 100 END,at_time);
      UPDATE public.transfers SET status='posted',action='post' WHERE id=transfer_id;
      response:=convert_to(json_build_object('id',transfer_id::text,'status','posted','sourceAccountId',source_id::text,
        'destinationAccountId',destination_id::text,'amountPaise',CASE WHEN n<=2000 THEN '1000000' ELSE '100' END)::text,'UTF8');
      UPDATE public.idempotency_keys SET status='completed',response_status_code=201,response_body=response,
        response_content_type='application/json; charset=utf-8' WHERE id=key_id;
      IF n%500=0 THEN SET CONSTRAINTS ALL IMMEDIATE;SET CONSTRAINTS ALL DEFERRED;END IF;
      IF n%10000=0 THEN RAISE NOTICE 'Protected seed progress: % transfers',n;END IF;
    END LOOP;
    INSERT INTO public.job_locks(job_name,last_run_at) VALUES ('demo_seed_'||current_setting('wallet.demo_seed'),clock_timestamp());
  END $seed$;`);
  await client.query('COMMIT');
  const counts=(await client.query(`SELECT (SELECT count(*)::text FROM public.users) AS users,
    (SELECT count(*)::text FROM public.accounts WHERE kind='user_wallet') AS wallets,(SELECT count(*)::text FROM public.transfers) AS transfers,
    (SELECT count(*)::text FROM public.ledger_entries) AS entries,(SELECT count(*)::text FROM public.accounts WHERE kind='user_wallet' AND balance_paise<0) AS negative_wallets,
    (SELECT coalesce(sum(amount_paise) FILTER(WHERE direction='debit'),0)::text FROM public.ledger_entries) AS debit,
    (SELECT coalesce(sum(amount_paise) FILTER(WHERE direction='credit'),0)::text FROM public.ledger_entries) AS credit`)).rows[0] as Record<string,string>;
  if(counts.users!=='1000'||counts.wallets!=='2000'||counts.transfers!=='100000'||counts.entries!=='200000'||counts.negative_wallets!=='0'||counts.debit!==counts.credit)throw new Error('Seed invariant verification failed');
  await writeFile('docs/evidence/demo-seed.json',JSON.stringify({databaseName:name,randomSeed:seed,elapsedMs:Date.now()-started,counts,protections:'All triggers, FKs and deferred constraints active; no bypass or balance writes',administratorId:'1'},null,2)+'\n');
  console.log(JSON.stringify({databaseName:name,randomSeed:seed,counts}));
} catch(error){await client.query('ROLLBACK');throw error;}
finally{client.release();await pool.end();}
