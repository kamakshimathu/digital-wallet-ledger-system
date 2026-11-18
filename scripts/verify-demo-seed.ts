import 'dotenv/config';
import {readFile,writeFile} from 'node:fs/promises';
import {createPool} from '../src/infrastructure/database/pool.js';
import {createReconciliationService} from '../src/services/reconciliation.service.js';
import {readReport} from '../src/repositories/reconciliation.repository.js';
const evidence=JSON.parse(await readFile('docs/evidence/demo-seed.json','utf8')) as {databaseName:string;counts:Record<string,string>;reconciliation?:unknown};
if(!/^wallet_demo_\d+_[a-f0-9]{8}$/.test(evidence.databaseName))throw new Error('Refusing an unexpected seed target');
const url=new URL(process.env.WORKER_DATABASE_URL??process.env.DATABASE_URL!);url.pathname=`/${evidence.databaseName}`;
const pool=createPool(url.toString(),2);
try {
  const result=await createReconciliationService(pool).run();
  if(result.status!=='completed'||!('reportId' in result))throw new Error('Seed reconciliation did not complete');
  const client=await pool.connect();let report:Record<string,unknown>;
  try{report=(await readReport(client,result.reportId))!;}finally{client.release();}
  if(report.issueCount!=='0'||report.entryCount!=='200000')throw new Error('Seed reconciliation found inconsistencies');
  evidence.reconciliation=report;await writeFile('docs/evidence/demo-seed.json',JSON.stringify(evidence,null,2)+'\n');
  console.log(JSON.stringify({databaseName:evidence.databaseName,counts:evidence.counts,checkSummary:report.checkSummary,issueCount:report.issueCount}));
} finally{await pool.end();}
