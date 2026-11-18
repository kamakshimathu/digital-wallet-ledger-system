import {z} from 'zod';
import {HttpError,jsonResponse} from '../domain/http.js';
import {compareAccountIds,planTransfer,positiveInteger} from '../domain/transfer.js';
import {insertLedgerEntry,lockAccount,readLockedAccounts} from '../repositories/transfer.repository.js';
import {effectiveReversal,insertReversal,inverseLegs,originalTransfer,postReversal} from '../repositories/reversal.repository.js';
import {idempotentOperation} from './idempotent-operation.js';
import {businessError} from './payment.service.js';
import {validateLockedFunds,type TransferDatabase} from './transfer.service.js';

export function createReversalService(database:TransferDatabase) {
  return {
    async reverse(userId:string,key:string,id:string,body:unknown) {
      if(!positiveInteger.safeParse(id).success)throw new HttpError(400,'INVALID_REQUEST','Invalid original transfer ID');
      return idempotentOperation(database,userId,key,`/transfers/${id}/reverse`,body,true,async(client,keyId)=>{
        const parsed=z.object({reason:z.string().trim().min(1).max(500)}).strict().safeParse(body);
        if(!parsed.success)throw new HttpError(400,'INVALID_REQUEST','A reversal reason is required');
        const original=await originalTransfer(client,id);
        if(!original)throw new HttpError(404,'NOT_FOUND','Original transfer not found');
        const legs=await inverseLegs(client,id);
        const ids=[...new Set([original.source_account_id,original.destination_account_id,...legs.map((leg)=>leg.accountId)])].sort(compareAccountIds);
        for(const accountId of ids)if(!await lockAccount(client,accountId))throw new HttpError(404,'NOT_FOUND','Account not found');
        const locked=(await originalTransfer(client,id,true))!;
        if(locked.status!=='posted'||locked.kind!=='payment')throw new HttpError(409,'INVALID_REVERSAL','Only posted original payments can be reversed');
        if(await effectiveReversal(client,id))throw new HttpError(409,'ALREADY_REVERSED','This payment already has an effective full reversal');
        const accounts=new Map((await readLockedAccounts(client,ids)).map((a)=>[a.id,a]));
        if([...accounts.values()].some((a)=>a.status!=='active'||a.currency!=='INR'))throw new HttpError(409,'ACCOUNT_CLOSED','All reversal accounts must remain active INR accounts');
        const entries=planTransfer({requestId:key,principalUserId:userId,sourceAccountId:locked.destination_account_id,
          destinationAccountId:locked.source_account_id,amountPaise:locked.amount_paise,entries:legs});
        try{validateLockedFunds(accounts,entries,{id:userId,role:'admin'});}catch(error){throw businessError(error)??error;}
        const reversalId=await insertReversal(client,locked,userId,keyId,parsed.data.reason);
        for(const entry of entries)await insertLedgerEntry(client,reversalId,entry);
        await postReversal(client,reversalId,parsed.data.reason);
        return jsonResponse(201,{id:reversalId,status:'posted',kind:'reversal',reversalOfTransferId:id,
          sourceAccountId:locked.destination_account_id,destinationAccountId:locked.source_account_id,amountPaise:locked.amount_paise});
      });
    },
  };
}
