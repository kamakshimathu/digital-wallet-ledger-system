import 'dotenv/config';
import {z} from 'zod';
import {createPool} from './pool.js';

async function main() {
  if(!process.argv.includes('--confirm-bootstrap'))throw new Error('Explicit --confirm-bootstrap is required; this creates the first trusted administrator');
  const email=z.email().parse(process.env.BOOTSTRAP_ADMIN_EMAIL??'admin@demo.invalid').toLowerCase();
  const pool=createPool(z.string().min(1).parse(process.env.MIGRATION_DATABASE_URL??process.env.DATABASE_URL),1);
  const client=await pool.connect();
  try {
    await client.query('BEGIN');await client.query('SELECT pg_advisory_xact_lock($1)',[170018]);
    const role=(await client.query<{rolsuper:boolean}>('SELECT rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0]!;
    if(!role.rolsuper)throw new Error('Bootstrap requires a trusted administrative database connection');
    const admins=(await client.query<{id:string;email:string;status:string}>("SELECT id,email,status FROM public.users WHERE role='admin' ORDER BY id")).rows;
    if(admins.length&&(admins.length!==1||admins[0]!.email!==email||admins[0]!.status!=='active'))throw new Error('Existing administrator state differs; no account or role will be changed');
    const user=admins[0]??(await client.query<{id:string;email:string}>("INSERT INTO public.users(email,display_name,role) VALUES ($1,'Trusted local provisioner','admin') RETURNING id,email",[email])).rows[0]!;
    for(const code of ['cash_in','cash_out'])await client.query(`INSERT INTO public.accounts(kind,system_code,name,normal_side)
      VALUES ('system',$1,$2,'debit') ON CONFLICT(system_code) DO NOTHING`,[code,code==='cash_in'?'Cash-in clearing':'Cash-out clearing']);
    await client.query('COMMIT');console.log(JSON.stringify({administratorId:user.id,email:user.email,systemAccounts:['cash_in','cash_out']}));
  } catch(error){await client.query('ROLLBACK');throw error;}
  finally{client.release();await pool.end();}
}
main().catch((error:unknown)=>{console.error(error instanceof Error?error.message:'Bootstrap failed');process.exitCode=1;});
