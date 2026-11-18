import type {Request,Response} from 'express';
import {z} from 'zod';
import {authenticate} from '../infrastructure/auth.js';
import {HttpError,type SavedResponse} from '../domain/http.js';
import type {createAccountService} from '../services/account.service.js';
import type {createReversalService} from '../services/reversal.service.js';
export interface CompletionServices {accounts:ReturnType<typeof createAccountService>;reversals:ReturnType<typeof createReversalService>;secret:string|undefined}
export function createCompletionController(services:CompletionServices) {
  const principal=(request:Request)=>authenticate(request.get('Authorization'),services.secret);
  const key=(request:Request)=>{
    const result=z.uuid().safeParse(request.get('Idempotency-Key'));
    if(!result.success)throw new HttpError(400,'INVALID_IDEMPOTENCY_KEY','A UUID Idempotency-Key header is required');
    if(Object.keys(request.query).length)throw new HttpError(400,'INVALID_REQUEST','Query parameters are not supported');
    return result.data.toLowerCase();
  };
  const send=(response:Response,saved:SavedResponse)=>response.status(saved.status).set('Content-Type',saved.contentType).send(saved.body);
  return {
    register:async(request:Request,response:Response)=>{const k=key(request);send(response,await services.accounts.register(principal(request),k,request.body as unknown));},
    wallet:async(request:Request,response:Response)=>{const k=key(request);send(response,await services.accounts.wallet(principal(request),String(request.params.id),k,request.body as unknown));},
    balance:async(request:Request,response:Response)=>{response.json(await services.accounts.balance(principal(request),String(request.params.id)));},
    statement:async(request:Request,response:Response)=>{response.json(await services.accounts.statement(principal(request),String(request.params.id),request.query));},
    reverse:async(request:Request,response:Response)=>{const k=key(request);send(response,await services.reversals.reverse(principal(request),k,String(request.params.id),request.body as unknown));},
  };
}
