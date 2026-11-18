import {z} from 'zod';
import {HttpError,jsonResponse} from '../domain/http.js';
import {positiveInteger} from '../domain/transfer.js';
import {findPrincipal} from '../repositories/transfer.repository.js';
import {accessibleWallet,createUser,createWallet,walletStatement} from '../repositories/account.repository.js';
import {idempotentOperation} from './idempotent-operation.js';
import type {TransferDatabase} from './transfer.service.js';

const registration=z.object({email:z.email().max(254).transform((value)=>value.trim().toLowerCase()),displayName:z.string().trim().min(1).max(100)}).strict();
const walletInput=z.object({name:z.string().trim().min(1).max(100),currency:z.literal('INR').optional()}).strict();
export const statementPagination=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(1000000).default(0)}).strict();
function validId(id:string) {if(!positiveInteger.safeParse(id).success)throw new HttpError(400,'INVALID_REQUEST','Expected a positive BIGINT ID');}
export function createAccountService(database:TransferDatabase) {
  return {
    async register(userId:string,key:string,body:unknown) {
      return idempotentOperation(database,userId,key,'/users',body,true,async(client)=>{
        const parsed=registration.safeParse(body);if(!parsed.success)throw new HttpError(400,'INVALID_REQUEST','Provide email and displayName only');
        const user=await createUser(client,parsed.data.email,parsed.data.displayName);
        if(!user)throw new HttpError(409,'EMAIL_EXISTS','This email is already registered');
        return jsonResponse(201,{id:user.id,email:user.email,displayName:user.display_name,role:'user'});
      });
    },
    async wallet(userId:string,ownerId:string,key:string,body:unknown) {
      validId(ownerId);
      return idempotentOperation(database,userId,key,`/users/${ownerId}/wallets`,body,false,async(client)=>{
        const parsed=walletInput.safeParse(body);if(!parsed.success)throw new HttpError(400,'INVALID_REQUEST','Provide wallet name and optional INR currency');
        const actor=(await findPrincipal(client,userId))!;
        if(actor.id!==ownerId&&actor.role!=='admin')throw new HttpError(403,'FORBIDDEN','Wallet creation requires its owner or an administrator');
        const owner=await findPrincipal(client,ownerId);
        if(!owner||owner.status!=='active')throw new HttpError(404,'NOT_FOUND','Active user not found');
        const wallet=await createWallet(client,ownerId,parsed.data.name);
        return jsonResponse(201,{id:wallet.id,ownerUserId:ownerId,currency:'INR',balancePaise:'0',name:parsed.data.name});
      });
    },
    async balance(userId:string,id:string) {
      validId(id);const client=await database.connect();
      try {
        const user=await findPrincipal(client,userId);if(!user||user.status!=='active')throw new HttpError(401,'UNAUTHORIZED','An active user is required');
        const account=await accessibleWallet(client,id,userId);if(!account)throw new HttpError(404,'NOT_FOUND','Wallet not found');
        return {walletId:account.id,currency:account.currency,balancePaise:account.balance_paise};
      } finally {client.release();}
    },
    async statement(userId:string,id:string,query:unknown) {
      validId(id);const pagination=statementPagination.safeParse(query);
      if(!pagination.success)throw new HttpError(400,'INVALID_REQUEST','Use limit 1..100 and offset 0..1000000');
      const client=await database.connect();
      try {
        const user=await findPrincipal(client,userId);if(!user||user.status!=='active')throw new HttpError(401,'UNAUTHORIZED','An active user is required');
        if(!await accessibleWallet(client,id,userId))throw new HttpError(404,'NOT_FOUND','Wallet not found');
        return {walletId:id,currency:'INR',...pagination.data,entries:await walletStatement(client,id,userId,pagination.data.limit,pagination.data.offset)};
      } finally {client.release();}
    },
  };
}
