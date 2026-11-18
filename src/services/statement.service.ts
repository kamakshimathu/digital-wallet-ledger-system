import { z } from 'zod';
import { HttpError,jsonResponse } from '../domain/http.js';
import { boundedCompletion,LlmError,statementIntent,type LlmProvider } from '../infrastructure/llm.js';
import { answerStatement,resolveCounterparty } from '../repositories/statement.repository.js';
import { idempotentOperation } from './idempotent-operation.js';
import type { TransferDatabase } from './transfer.service.js';

export function createStatementService(database:TransferDatabase,provider:LlmProvider,timeoutMs=2000) {
  return {
    async ask(userId:string,pathUserId:string,key:string,body:unknown) {
      if(userId!==pathUserId) throw new HttpError(403,'FORBIDDEN','Statements are limited to the authenticated caller');
      return idempotentOperation(database,userId,key,`/users/${pathUserId}/statement/ask`,body,false,async(client)=>{
        const request=z.object({question:z.string().trim().min(1).max(1000)}).strict().safeParse(body);
        if(!request.success) throw new HttpError(400,'INVALID_REQUEST','Provide a bounded question string');
        let output:unknown;
        try {output=await boundedCompletion(provider,'statement',request.data,timeoutMs);}
        catch(error) {
          if(error instanceof LlmError && error.code==='LLM_INVALID_JSON') throw new HttpError(422,error.code,'The question could not be interpreted safely');
          throw new HttpError(503,'LLM_UNAVAILABLE','The question interpreter is unavailable');
        }
        const intent=statementIntent.safeParse(output);
        if(!intent.success) throw new HttpError(422,'UNSUPPORTED_QUESTION','Only the four documented question types are supported');
        const duration=Date.parse(intent.data.to)-Date.parse(intent.data.from);
        if(duration<0||duration>365*86400000) throw new HttpError(422,'INVALID_DATE_RANGE','Use an ordered range of at most 366 inclusive UTC dates');
        let counterpartyId:string|null=null;
        if(intent.data.type==='total_sent') {
          const people=await resolveCounterparty(client,userId,intent.data.counterparty);
          if(people.length!==1) throw new HttpError(422,people.length?'AMBIGUOUS_COUNTERPARTY':'COUNTERPARTY_NOT_FOUND','Specify one known, unambiguous counterparty');
          counterpartyId=people[0]!.id;
        }
        const answer=await answerStatement(client,userId,intent.data,counterpartyId);
        if(BigInt(answer.count)>1000n) throw new HttpError(422,'RANGE_TOO_LARGE','Narrow the date range to at most 1000 supporting transfers');
        return jsonResponse(200,{query:intent.data.type,from:intent.data.from,to:intent.data.to,timezone:'UTC',
          amountPaise:intent.data.type==='count'?null:intent.data.type==='largest'?answer.largest:answer.total,
          count:intent.data.type==='largest'?(answer.largest===null?'0':'1'):answer.count,
          transferIds:intent.data.type==='largest'?answer.transfer_ids.slice(0,1):answer.transfer_ids,provider:provider.name});
      });
    },
  };
}
