import {Router} from 'express';
import {createCompletionController,type CompletionServices} from '../controllers/completion.controller.js';
export function createCompletionRouter(services:CompletionServices) {
  const router=Router({caseSensitive:true,strict:true});
  router.use((_request,response,next)=>{response.set('Cache-Control','no-store');next();});
  const controller=createCompletionController(services);
  router.post('/users',controller.register);router.post('/users/:id/wallets',controller.wallet);
  router.get('/wallets/:id/balance',controller.balance);router.get('/wallets/:id/statement',controller.statement);
  router.post('/transfers/:id/reverse',controller.reverse);
  return router;
}
