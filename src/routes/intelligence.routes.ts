import {Router} from 'express';
import {createIntelligenceController,type IntelligenceServices} from '../controllers/intelligence.controller.js';
export function createIntelligenceRouter(services:IntelligenceServices) {
  const router=Router({caseSensitive:true,strict:true});
  router.use((_request,response,next)=>{response.set('Cache-Control','no-store');next();});
  const controller=createIntelligenceController(services);
  router.post('/admin/risk/:transfer_id/decision',controller.decide);
  router.get('/admin/risk/queue',controller.queue);
  router.post('/users/:id/statement/ask',controller.ask);
  return router;
}
