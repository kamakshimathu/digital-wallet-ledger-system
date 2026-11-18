import type {Request,Response} from 'express';
import {z} from 'zod';
import {authenticate} from '../infrastructure/auth.js';
import {HttpError,type SavedResponse} from '../domain/http.js';
import type {createRiskService} from '../services/risk.service.js';
import type {createStatementService} from '../services/statement.service.js';

export interface IntelligenceServices {risk:ReturnType<typeof createRiskService>;statement:ReturnType<typeof createStatementService>;secret:string|undefined}
export function createIntelligenceController(services:IntelligenceServices) {
  const principal=(request:Request)=>authenticate(request.get('Authorization'),services.secret);
  const key=(request:Request)=>{
    const parsed=z.uuid().safeParse(request.get('Idempotency-Key'));
    if(!parsed.success)throw new HttpError(400,'INVALID_IDEMPOTENCY_KEY','A UUID Idempotency-Key header is required');
    if(Object.keys(request.query).length)throw new HttpError(400,'INVALID_REQUEST','Query parameters are not supported');
    return parsed.data.toLowerCase();
  };
  const send=(response:Response,result:SavedResponse)=>response.status(result.status).set('Content-Type',result.contentType).send(result.body);
  return {
    decide:async(request:Request,response:Response)=>{const requestKey=key(request);send(response,await services.risk.decide(principal(request),requestKey,String(request.params.transfer_id),request.body as unknown));},
    queue:async(request:Request,response:Response)=>{response.json(await services.risk.queue(principal(request),String(request.query.after??'0'),Number(request.query.limit??50)));},
    ask:async(request:Request,response:Response)=>{const requestKey=key(request);send(response,await services.statement.ask(principal(request),String(request.params.id),requestKey,request.body as unknown));},
  };
}
