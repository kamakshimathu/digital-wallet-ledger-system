import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {issueToken} from '../src/infrastructure/auth.js';
const fixture=JSON.parse(await readFile('docs/evidence/clean-room.json','utf8')) as {
  project:string;envFile:string;ports:{api:string};result:{administratorId:string;aliceId:string;sourceWalletId:string;destinationWalletId:string;answer:{from:string}};
};
if(!/^wallet-clean-[a-f0-9]{8}$/.test(fixture.project)||!/^\.env\.cleanroom-[a-f0-9]{8}$/.test(fixture.envFile))throw new Error('Unexpected demo context');
const values:Record<string,string>={};for(const line of (await readFile(fixture.envFile,'utf8')).split('\n')){const at=line.indexOf('=');if(at>0)values[line.slice(0,at)]=line.slice(at+1);}
const base=`http://127.0.0.1:${fixture.ports.api}`;const f=fixture.result;
function auth(user:string){return `Bearer ${issueToken(values.AUTH_TOKEN_SECRET!,user,Math.floor(Date.now()/1000)+900)}`;}
async function call(method:string,path:string,user:string,body?:unknown,key=randomUUID()) {
  const headers:Record<string,string>={Authorization:auth(user),'Content-Type':'application/json'};if(method==='POST')headers['Idempotency-Key']=key;
  const response=await fetch(base+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
  const text=await response.text();return {status:response.status,text,body:JSON.parse(text) as Record<string,unknown>};
}
try {
  const key=randomUUID();const input={sourceAccountId:f.sourceWalletId,destinationAccountId:f.destinationWalletId,amountPaise:'100'};
  const posted=await call('POST','/transfers',f.aliceId,input,key);
  if(posted.status!==201)throw new Error('Demo successful transfer did not post');
  const detail=await call('GET',`/transfers/${posted.body.id}`,f.aliceId);
  if((detail.body.ledgerEntries as unknown[]).length!==2)throw new Error('Demo ledger entries missing');
  const retry=await call('POST','/transfers',f.aliceId,input,key);
  if(retry.status!==201||retry.text!==posted.text)throw new Error('Demo exact retry failed');
  const before=(await call('GET',`/wallets/${f.sourceWalletId}/balance`,f.aliceId)).body.balancePaise;
  const held=await call('POST','/transfers',f.aliceId,{...input,amountPaise:'2001'});
  if(held.status!==202)throw new Error('Demo spike did not hold');
  const after=(await call('GET',`/wallets/${f.sourceWalletId}/balance`,f.aliceId)).body.balancePaise;
  if(before!==after)throw new Error('Held demo moved funds');
  const queue=await call('GET','/admin/risk/queue',f.administratorId);
  const review=(queue.body.items as {id:string;flags:unknown[]}[]).find((item)=>item.id===held.body.id);
  if(!review?.flags.length)throw new Error('Demo risk evidence missing');
  const requestKey=randomUUID();let accepted=await call('POST','/admin/reconciliation/run',f.administratorId,{},requestKey);
  for(let i=0;accepted.status===409&&i<10;i++){await setTimeout(100);accepted=await call('POST','/admin/reconciliation/run',f.administratorId,{},requestKey);}
  if(accepted.status!==202)throw new Error('Demo reconciliation not accepted');
  let report:Awaited<ReturnType<typeof call>>|undefined;
  for(let i=0;i<100;i++){report=await call('GET',String(accepted.body.statusUrl),f.administratorId);if(report.body.status==='completed')break;await setTimeout(100);}
  if(report?.body.status!=='completed'||report.body.issueCount!=='0')throw new Error('Demo reconciliation failed');
  const question=`How much did I send to Bob between ${f.answer.from} and ${new Date().toISOString().slice(0,10)}?`;
  const answer=await call('POST',`/users/${f.aliceId}/statement/ask`,f.aliceId,{question});
  if(answer.status!==200||answer.body.amountPaise!=='1100'||!(answer.body.transferIds as string[]).includes(String(posted.body.id)))throw new Error('Demo statement evidence wrong');
  await writeFile('docs/evidence/demo-run.json',JSON.stringify({project:fixture.project,posted:posted.body,ledger:detail.body.ledgerEntries,exactRetry:true,held:held.body,balanceBeforeHold:before,balanceAfterHold:after,review,reconciliation:report.body,question,answer:answer.body},null,2)+'\n');
  console.log('Five-minute demo verified: posted transfer, exact retry, held evidence, zero-issue reconciliation and SQL-backed 1100-paise answer');
} finally {
  if(!process.argv.includes('--keep-running'))await promisify(execFile)('docker',['compose','--env-file',fixture.envFile,'-p',fixture.project,'stop'],{env:{...process.env,...values}});
}
