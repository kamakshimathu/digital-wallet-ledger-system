import 'dotenv/config';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {createPool} from '../src/infrastructure/database/pool.js';
import {runMigrations} from '../src/infrastructure/database/migrations.js';
import {walletStatementSql} from '../src/repositories/account.repository.js';

const base=process.env.SEED_ADMIN_DATABASE_URL??process.env.MIGRATION_DATABASE_URL;
if(!base)throw new Error('Administrative database URL required');
const name=`wallet_statement_test_${randomUUID().replaceAll('-','')}`;const control=createPool(base,1);
try{await control.query(`CREATE DATABASE "${name}"`);}finally{await control.end();}
const url=new URL(base);url.pathname=`/${name}`;const pool=createPool(url.toString(),1);await runMigrations(pool);
const client=await pool.connect();client.on('notice',(notice)=>{if(notice.message?.startsWith('Statement fixture:'))console.log(notice.message);});
try {
  console.log(`Loading protected statement fixture ${name}: more than 100000 entries on one user wallet`);
  for(let batchStart=0;batchStart<=100101;batchStart+=500) {
  await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='0'");
  await client.query("SELECT set_config('wallet.offset_start',$1,true)",[String(batchStart)]);
  await client.query(`DO $fixture$
  DECLARE owner_id bigint;admin_id bigint;a bigint;b bigint;cash bigint;key_id bigint;transfer_id bigint;source_id bigint;destination_id bigint;n integer;
  BEGIN
    IF current_setting('wallet.offset_start')::integer=0 THEN
    INSERT INTO public.users(email,display_name) VALUES ('owner@statement.invalid','Statement owner') RETURNING id INTO owner_id;
    INSERT INTO public.users(email,display_name,role) VALUES ('admin@statement.invalid','Statement provisioner','admin') RETURNING id INTO admin_id;
    INSERT INTO public.accounts(owner_user_id,kind,name) VALUES(owner_id,'user_wallet','Large statement') RETURNING id INTO a;
    INSERT INTO public.accounts(owner_user_id,kind,name) VALUES(owner_id,'user_wallet','Counter-wallet') RETURNING id INTO b;
    INSERT INTO public.accounts(kind,system_code,name,normal_side) VALUES('system','cash_in','Statement clearing','debit') RETURNING id INTO cash;
    ELSE
      SELECT id INTO owner_id FROM public.users WHERE email='owner@statement.invalid';
      SELECT id INTO admin_id FROM public.users WHERE email='admin@statement.invalid';
      SELECT id INTO a FROM public.accounts WHERE name='Large statement';
      SELECT id INTO b FROM public.accounts WHERE name='Counter-wallet';
      SELECT id INTO cash FROM public.accounts WHERE system_code='cash_in';
    END IF;
    PERFORM id FROM public.accounts ORDER BY id FOR UPDATE;
    FOR n IN current_setting('wallet.offset_start')::integer..least(current_setting('wallet.offset_start')::integer+499,100101) LOOP
      source_id:=CASE WHEN n=0 THEN cash WHEN n%2=1 THEN a ELSE b END;
      destination_id:=CASE WHEN n=0 THEN a WHEN n%2=1 THEN b ELSE a END;
      INSERT INTO public.idempotency_keys(user_id,key,request_hash,path)
        VALUES(CASE WHEN n=0 THEN admin_id ELSE owner_id END,md5('statement:'||n)::uuid,
          encode(sha256(convert_to('statement:'||n,'UTF8')),'hex'),'/benchmark/statement') RETURNING id INTO key_id;
      INSERT INTO public.transfers(requested_by_user_id,idempotency_key_id,source_account_id,destination_account_id,amount_paise,actor_user_id,actor_kind)
        VALUES(CASE WHEN n=0 THEN admin_id ELSE owner_id END,key_id,source_id,destination_id,CASE WHEN n=0 THEN 1000000 ELSE 100 END,
          CASE WHEN n=0 THEN admin_id ELSE owner_id END,CASE WHEN n=0 THEN 'admin' ELSE 'user' END) RETURNING id INTO transfer_id;
      INSERT INTO public.ledger_entries(transfer_id,account_id,direction,amount_paise)
        VALUES(transfer_id,source_id,'debit',CASE WHEN n=0 THEN 1000000 ELSE 100 END),(transfer_id,destination_id,'credit',CASE WHEN n=0 THEN 1000000 ELSE 100 END);
      UPDATE public.transfers SET status='posted',action='post' WHERE id=transfer_id;
      UPDATE public.idempotency_keys SET status='completed',response_status_code=201,response_body=convert_to(json_build_object('id',transfer_id::text,'status','posted')::text,'UTF8'),response_content_type='application/json' WHERE id=key_id;
      IF n%500=0 THEN SET CONSTRAINTS ALL IMMEDIATE;SET CONSTRAINTS ALL DEFERRED;END IF;
      IF n>0 AND n%20000=0 THEN RAISE NOTICE 'Statement fixture: % posted transfers',n;END IF;
    END LOOP;
  END $fixture$;`);
  await client.query('COMMIT');
  }
  await client.query("SET statement_timeout='120s'");
  for(const table of ['accounts','users','ledger_entries','transfers'])await client.query(`VACUUM (ANALYZE) public.${table}`);
  const count=(await client.query<{count:string}>('SELECT count(*)::text AS count FROM public.ledger_entries WHERE account_id=$1',['1'])).rows[0]!.count;
  if(BigInt(count)<=100000n)throw new Error('Statement dataset is not large enough');
  const plans:Record<string,unknown>={};
  for(const offset of [0,100000]) {
    const parameters=['1','1',50,offset];
    const plan=(await client.query(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${walletStatementSql}`,parameters)).rows[0];
    const rows=(await client.query(walletStatementSql,parameters)).rows;
    if(rows.length!==50)throw new Error('Expected a full 50-entry page');
    plans[String(offset)]={sql:walletStatementSql,parameters,plan,returnedRows:rows.length};
    console.log('OFFSET',offset,JSON.stringify(plan));
  }
  await writeFile('docs/evidence/statement-offset.json',JSON.stringify({databaseName:name,walletId:'1',ownerId:'1',walletEntryCount:count,protections:'No disabled triggers, no balance rewrites, all deferred checks enforced',plans},null,2)+'\n');
} finally{await client.query('ROLLBACK').catch(()=>{});client.release();await pool.end();}
