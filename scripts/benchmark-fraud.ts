import 'dotenv/config';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {writeFile} from 'node:fs/promises';
import {isolatedReconciliationFixture} from '../tests/support/reconciliation-fixtures.js';
import {createTestAccount} from '../tests/support/transfer-fixtures.js';
import {createTransferService} from '../src/services/transfer.service.js';
import {createPaymentService} from '../src/services/payment.service.js';
import {createFraudEvaluator} from '../src/services/fraud.service.js';
import {fraudSql} from '../src/repositories/fraud.repository.js';

const f=await isolatedReconciliationFixture(1);const legacy=createTransferService(f.api);
const modes=['baseline','velocity','amount_spike','new_payee_large','all'] as const;
const sources:string[]=[];const results:Record<string,unknown>={};
try {
  console.log('Preparing 150 independent wallets with one historical outgoing payment each');
  for(let i=0;i<150;i++) {
    const client=await f.api.connect();let id:string;
    try{id=await createTestAccount(client,f.owner);}finally{client.release();}
    sources.push(id);
    await legacy.transfer({requestId:randomUUID(),principalUserId:f.administrator,sourceAccountId:f.system,destinationAccountId:id,amountPaise:'10000000'});
    await legacy.transfer({requestId:randomUUID(),principalUserId:f.owner,sourceAccountId:id,destinationAccountId:f.spare,amountPaise:'1000000'});
  }
  await f.corrupt(async(client)=>{await client.query("UPDATE public.transfers SET created_at=clock_timestamp()-interval '1 day' WHERE source_account_id=ANY($1::bigint[])",[sources]);});
  let index=0;
  for(const mode of modes) {
    await f.admin.query('UPDATE public.fraud_rules SET enabled=($1=\'all\' OR code=$1)',[mode]);
    const service=createPaymentService(f.api,mode==='baseline'?undefined:createFraudEvaluator());
    const times:number[]=[];const statuses:number[]=[];
    for(let n=0;n<30;n++) {
      const sourceAccountId=sources[index++]!;const start=performance.now();
      const response=await service.post(f.owner,randomUUID(),'/transfers',{sourceAccountId,destinationAccountId:f.spare,amountPaise:'1100000'});
      times.push(performance.now()-start);statuses.push(response.status);
    }
    if(statuses.some((status)=>status!==201))throw new Error('Benchmark paths must all post, avoiding HOLD versus post confounding');
    const sorted=[...times].sort((a,b)=>a-b);
    results[mode]={samples:times,statuses,meanMs:times.reduce((a,b)=>a+b,0)/times.length,p50Ms:sorted[14],p95Ms:sorted[28]};
    console.log(mode,JSON.stringify({meanMs:(results[mode] as {meanMs:number}).meanMs,p50Ms:sorted[14],p95Ms:sorted[28]}));
  }
  const at=new Date().toISOString();const plans:Record<string,unknown>={};
  for(const [name,sql] of Object.entries(fraudSql)) {
    const parameters=name==='payee'?[sources.at(-1),f.owner]:[sources.at(-1),at,name==='velocity'?600:2592000];
    plans[name]={sql,parameters,plan:(await f.admin.query(`EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${sql}`,parameters)).rows[0]};
  }
  await writeFile('docs/evidence/fraud-performance.json',JSON.stringify({databaseName:f.databaseName,measuredAt:at,amountPaise:'1100000',samplesPerMode:30,results,plans},null,2)+'\n');
  console.log('Saved actual latency samples and query plans to docs/evidence/fraud-performance.json');
} finally {await f.close();}
