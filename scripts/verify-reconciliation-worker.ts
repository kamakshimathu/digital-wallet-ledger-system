import 'dotenv/config';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import { isolatedReconciliationFixture } from '../tests/support/reconciliation-fixtures.js';
import { createReconciliationAdminService } from '../src/services/reconciliation-admin.service.js';
import {createTransferService} from '../src/services/transfer.service.js';
import {createPaymentService} from '../src/services/payment.service.js';
import {createFraudEvaluator} from '../src/services/fraud.service.js';

const execute = promisify(execFile);
const f = await isolatedReconciliationFixture();
const container = `wallet-m4-worker-check-${randomUUID()}`;
const url = new URL(f.worker.options.connectionString!); url.hostname = 'postgres'; url.port = '5432';
const accepted = await createReconciliationAdminService(f.api).accept(f.administrator, randomUUID(), {});
const receipt = JSON.parse(accepted.body.toString()) as { reportId: string };
await createTransferService(f.api).transfer({requestId:randomUUID(),principalUserId:f.owner,sourceAccountId:f.wallet,destinationAccountId:f.spare,amountPaise:'100'});
const heldResponse=await createPaymentService(f.api,createFraudEvaluator()).post(f.owner,randomUUID(),'/transfers',{
  sourceAccountId:f.wallet,destinationAccountId:f.spare,amountPaise:'501'});
if(heldResponse.status!==202)throw new Error('Worker verification requires an actual held transfer');
const held=JSON.parse(heldResponse.body.toString()) as {id:string};
await f.corrupt(async(client)=>{await client.query("UPDATE public.transfer_risk_flags SET created_at=clock_timestamp()-interval '2 days' WHERE transfer_id=$1",[held.id]);});
const logs: string[] = [];
const child = spawn('docker', ['run', '--rm', '--name', container, '--network', 'digital-wallet-ledger-system_default',
  '--env', `DATABASE_URL=${url.toString()}`, '--env', 'RECONCILIATION_SCHEDULE_ENABLED=true',
  '--env', 'RECONCILIATION_POLL_MS=100', 'digital-wallet-ledger-system:local', 'node', 'dist/worker.js'],
{ stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.on('data', (data: Buffer) => { logs.push(data.toString()); });
child.stderr.on('data', (data: Buffer) => { logs.push(data.toString()); });
const exited = new Promise<number | null>((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
try {
  const deadline = Date.now() + 30000;
  let result: { status: string; issue_count: string } | undefined;
  let explanation: {explanation_status:string;explanation_label:string;explanation_attempt_count:number}|undefined;
  while (Date.now() < deadline) {
    result = (await f.admin.query<{ status: string; issue_count: string }>('SELECT status,issue_count FROM public.reconciliation_reports WHERE id=$1', [receipt.reportId])).rows[0];
    explanation=(await f.admin.query<{explanation_status:string;explanation_label:string;explanation_attempt_count:number}>(
      'SELECT explanation_status,explanation_label,explanation_attempt_count FROM public.transfer_risk_flags WHERE transfer_id=$1',[held.id])).rows[0];
    if (result?.status === 'completed'&&explanation?.explanation_status==='completed') break;
    await setTimeout(100);
  }
  if (result?.status !== 'completed' || result.issue_count !== '0') throw new Error('Container worker did not complete the accepted isolated run');
  if(explanation?.explanation_status!=='completed'||explanation.explanation_label!=='review')throw new Error('Worker did not persist mock risk explanation');
  const state=(await f.admin.query(`SELECT t.status,(SELECT count(*)::text FROM public.ledger_entries WHERE transfer_id=t.id) AS entry_count,
    (SELECT balance_paise::text FROM public.accounts WHERE id=t.source_account_id) AS balance_paise FROM public.transfers t WHERE t.id=$1`,[held.id])).rows[0] as {status:string;entry_count:string;balance_paise:string};
  if(state.status!=='held'||state.entry_count!=='0'||state.balance_paise!=='900')throw new Error('Explanations must not move held money');
  await execute('docker', ['stop', '--time', '180', container]);
  const exitCode = await exited;
  if (exitCode !== 0) throw new Error(`Worker did not shut down gracefully: ${exitCode}`);
  await writeFile('docs/evidence/reconciliation-worker.json', JSON.stringify({ databaseName: f.databaseName,
    admissionStatus: accepted.status, reportId: receipt.reportId, persistedResult: result, explanation,heldTransfer:state, shutdownExitCode: exitCode, logs }, null, 2) + '\n');
  console.log('Docker worker completed reconciliation and a mock risk explanation without moving held money; SIGTERM exit 0');
} finally {
  await execute('docker', ['stop', '--time', '180', container]).catch(() => {});
  await exited.catch(() => {});
  await f.close();
}
