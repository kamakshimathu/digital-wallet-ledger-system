import {randomBytes,randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {readFile,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {issueToken} from '../src/infrastructure/auth.js';

const execute=promisify(execFile);const suffix=randomUUID().slice(0,8);const project=`wallet-clean-${suffix}`;
async function freePort(){const server=createServer();await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const address=server.address();if(!address||typeof address==='string')throw new Error('Cannot allocate port');const port=address.port;await new Promise<void>((resolve)=>server.close(()=>resolve()));return port;}
const values:Record<string,string>={};
for(const line of (await readFile('.env.example','utf8')).split(/\r?\n/)){const at=line.indexOf('=');if(at>0&&/^[A-Z_]+$/.test(line.slice(0,at)))values[line.slice(0,at)]=line.slice(at+1);}
Object.assign(values,{POSTGRES_DB:`wallet_clean_test_${suffix}`,POSTGRES_PASSWORD:randomBytes(16).toString('hex'),API_DATABASE_PASSWORD:randomBytes(16).toString('hex'),WORKER_DATABASE_PASSWORD:randomBytes(16).toString('hex'),AUTH_TOKEN_SECRET:randomBytes(32).toString('hex'),PORT:String(await freePort()),POSTGRES_PORT:String(await freePort()),RECONCILIATION_POLL_MS:'100'});
const envFile=`.env.cleanroom-${suffix}`;await writeFile(envFile,Object.entries(values).map(([k,v])=>`${k}=${v}`).join('\n')+'\n',{mode:0o600,flag:'wx'});
const args=['compose','--env-file',envFile,'-p',project];
const run=(command:string[])=>execute('docker',[...args,...command],{env:{...process.env,...values},maxBuffer:10*1024*1024});
const evidence:Record<string,unknown>={project,envFile,ports:{api:values.PORT,postgres:values.POSTGRES_PORT},calls:[]};
const calls=evidence.calls as {method:string;path:string;status:number}[];
const base=`http://127.0.0.1:${values.PORT}`;
function token(id:string){return issueToken(values.AUTH_TOKEN_SECRET!,id,Math.floor(Date.now()/1000)+900);}
async function call(method:string,path:string,user:string|undefined,body?:unknown,key=randomUUID()) {
  const headers:Record<string,string>={'Content-Type':'application/json'};if(user)headers.Authorization=`Bearer ${token(user)}`;if(method==='POST')headers['Idempotency-Key']=key;
  const response=await fetch(base+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
  const text=await response.text();calls.push({method,path,status:response.status});
  return {status:response.status,text,body:JSON.parse(text) as Record<string,unknown>};
}
function expectStatus(result:{status:number},status:number){if(result.status!==status)throw new Error(`Expected HTTP ${status}, observed ${result.status}`);}
try {
  console.log(`Starting fresh Compose project ${project} with independent ports, database and volume`);
  await run(['up','--build','-d','--wait']);
  expectStatus(await call('GET','/health',undefined),200);expectStatus(await call('GET','/health/ready',undefined),200);
  const boot=await run(['run','--rm','--no-deps','-T','migrate','node','dist/infrastructure/database/bootstrap-admin.js','--confirm-bootstrap']);
  const administrator=(JSON.parse(boot.stdout.trim().split('\n').at(-1)!) as {administratorId:string}).administratorId;
  const alice=await call('POST','/users',administrator,{email:'alice@cleanroom.invalid',displayName:'Alice'});expectStatus(alice,201);
  const bob=await call('POST','/users',administrator,{email:'bob@cleanroom.invalid',displayName:'Bob'});expectStatus(bob,201);
  const a=String(alice.body.id),b=String(bob.body.id);
  const source=await call('POST',`/users/${a}/wallets`,a,{name:'Alice wallet'});expectStatus(source,201);
  const destination=await call('POST',`/users/${b}/wallets`,b,{name:'Bob wallet'});expectStatus(destination,201);
  const sourceId=String(source.body.id),destinationId=String(destination.body.id);
  const empty=await call('GET',`/wallets/${sourceId}/statement?limit=10&offset=0`,a);expectStatus(empty,200);
  if((empty.body.entries as unknown[]).length!==0)throw new Error('New wallet statement must be empty');
  expectStatus(await call('GET',`/wallets/${sourceId}/balance`,a),200);
  expectStatus(await call('POST','/transfers/topup',administrator,{accountId:sourceId,amountPaise:'1000000'}),201);
  const key=randomUUID();const payment={sourceAccountId:sourceId,destinationAccountId:destinationId,amountPaise:'1000'};
  const original=await call('POST','/transfers',a,payment,key);expectStatus(original,201);
  const replay=await call('POST','/transfers',a,payment,key);expectStatus(replay,201);if(replay.text!==original.text)throw new Error('Replay bytes differ');
  const details=await call('GET',`/transfers/${original.body.id}`,a);expectStatus(details,200);
  if((details.body.ledgerEntries as unknown[]).length!==2)throw new Error('Expected exactly two original ledger entries');
  expectStatus(await call('POST','/transfers/withdraw',a,{accountId:sourceId,amountPaise:'100'}),201);
  const reverse=await call('POST',`/transfers/${original.body.id}/reverse`,administrator,{reason:'Clean-room approved refund'});expectStatus(reverse,201);
  const held=await call('POST','/transfers',a,{sourceAccountId:sourceId,destinationAccountId:destinationId,amountPaise:'3000'});expectStatus(held,202);
  const queue=await call('GET','/admin/risk/queue',administrator);expectStatus(queue,200);
  if((queue.body.items as unknown[]).length!==1)throw new Error('Held review queue missing');
  expectStatus(await call('POST',`/admin/risk/${held.body.id}/decision`,administrator,{action:'reject',reason:'Clean-room administrative review'}),200);
  const reconciliationKey=randomUUID();let admission=await call('POST','/admin/reconciliation/run',administrator,{},reconciliationKey);
  for(let i=0;admission.status===409&&i<10;i++){await setTimeout(100);admission=await call('POST','/admin/reconciliation/run',administrator,{},reconciliationKey);}
  expectStatus(admission,202);let report:Awaited<ReturnType<typeof call>>|undefined;
  for(let i=0;i<100;i++){report=await call('GET',String(admission.body.statusUrl),administrator);if(report.body.status==='completed')break;await setTimeout(100);}
  if(report?.body.status!=='completed'||report.body.issueCount!=='0')throw new Error('Asynchronous reconciliation failed');
  const day=new Date().toISOString().slice(0,10);
  const answer=await call('POST',`/users/${a}/statement/ask`,a,{question:`How much did I send to Bob between ${day} and ${day}?`});expectStatus(answer,200);
  if(answer.body.amountPaise!=='1000')throw new Error('SQL-backed statement evidence incorrect');
  expectStatus(await call('GET',`/wallets/${sourceId}/statement?limit=2&offset=1`,a),200);
  evidence.result={endpoints:14,exactReplay:true,administratorId:administrator,aliceId:a,bobId:b,sourceWalletId:sourceId,destinationWalletId:destinationId,originalTransfer:original.body,reversal:reverse.body,held:held.body,reconciliation:report.body,answer:answer.body};
  evidence.services=(await run(['ps','-a'])).stdout;
  evidence.workerLogs=(await run(['logs','--tail','5','worker'])).stdout;
  await writeFile('docs/evidence/clean-room.json',JSON.stringify(evidence,null,2)+'\n');
  console.log('Fresh startup, all 14 mandatory endpoints, exact replay, held workflow, reconciliation and offline Q&A verified');
} finally {
  if(!process.argv.includes('--keep-running')) {
    await run(['stop']).catch(()=>{});
    console.log(`Stopped isolated project ${project}; its volume and private ignored environment file are retained`);
  } else console.log(`Isolated project ${project} remains running for the five-minute demo; secrets remain only in ${envFile}`);
}
