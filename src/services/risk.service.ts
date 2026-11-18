import { z } from 'zod';
import { HttpError,jsonResponse } from '../domain/http.js';
import { compareAccountIds,planTransfer,positiveInteger } from '../domain/transfer.js';
import { findPrincipal,insertLedgerEntry,lockAccount,readLockedAccounts } from '../repositories/transfer.repository.js';
import { decideRisk,riskQueue,riskTransfer } from '../repositories/risk.repository.js';
import { businessError } from './payment.service.js';
import { idempotentOperation } from './idempotent-operation.js';
import { validateLockedFunds,type TransferDatabase } from './transfer.service.js';

const decision = z.object({action:z.enum(['approve','release','reject']),reason:z.string().trim().min(1).max(500)}).strict();
export function createRiskService(database: TransferDatabase) {
  return {
    async decide(userId:string,key:string,id:string,body:unknown) {
      if (!positiveInteger.safeParse(id).success) throw new HttpError(400,'INVALID_REQUEST','Invalid transfer ID');
      return idempotentOperation(database,userId,key,`/admin/risk/${id}/decision`,body,true,async(client)=>{
        const parsed=decision.safeParse(body); if(!parsed.success) throw new HttpError(400,'INVALID_REQUEST','Provide action and reason');
        const initial=await riskTransfer(client,id); if(!initial) throw new HttpError(404,'NOT_FOUND','Transfer not found');
        for(const accountId of [initial.source_account_id,initial.destination_account_id].sort(compareAccountIds)) {
          if(!await lockAccount(client,accountId)) throw new HttpError(404,'NOT_FOUND','Account not found');
        }
        const transfer=(await riskTransfer(client,id,true))!;
        if(transfer.status!=='held') throw new HttpError(409,'INVALID_TRANSFER_STATE','Only held transfers may be decided');
        const action=parsed.data.action==='approve'?'release':parsed.data.action;
        if(action==='reject') {
          await decideRisk(client,id,userId,'reject',parsed.data.reason);
          return jsonResponse(200,{id,status:'rejected'});
        }
        const entries=planTransfer({requestId:key,principalUserId:userId,sourceAccountId:transfer.source_account_id,
          destinationAccountId:transfer.destination_account_id,amountPaise:transfer.amount_paise});
        const accounts=new Map((await readLockedAccounts(client,[transfer.source_account_id,transfer.destination_account_id])).map((a)=>[a.id,a]));
        try {
          if([...accounts.values()].some((a)=>a.status!=='active'||a.currency!=='INR')) throw new HttpError(409,'ACCOUNT_CLOSED','Accounts must remain active INR accounts');
          validateLockedFunds(accounts,entries,{id:userId,role:'admin'});
        } catch(error) {
          const failure=businessError(error); if(!failure) throw error;
          await decideRisk(client,id,userId,'release_failed',`${parsed.data.reason}: ${failure.code}`);
          return jsonResponse(failure.status,{error:failure.message,code:failure.code,id,status:'held'});
        }
        for(const entry of entries) await insertLedgerEntry(client,id,entry);
        await decideRisk(client,id,userId,'release',parsed.data.reason);
        return jsonResponse(200,{id,status:'posted'});
      });
    },
    async queue(userId:string,after='0',limit=50) {
      if((after!=='0'&&!positiveInteger.safeParse(after).success)||!Number.isInteger(limit)||limit<1||limit>100) throw new HttpError(400,'INVALID_REQUEST','Invalid pagination');
      const client=await database.connect();
      try {
        const user=await findPrincipal(client,userId);
        if(!user||user.status!=='active') throw new HttpError(401,'UNAUTHORIZED','An active user is required');
        if(user.role!=='admin') throw new HttpError(403,'FORBIDDEN','Administrator access is required');
        return {items:await riskQueue(client,after,limit)};
      } finally {client.release();}
    },
  };
}
