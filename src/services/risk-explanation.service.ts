import { boundedCompletion,LlmError,riskExplanation,type LlmProvider } from '../infrastructure/llm.js';
import type { TransferDatabase } from './transfer.service.js';

export function createRiskExplanationService(database:TransferDatabase,provider:LlmProvider,timeoutMs=2000) {
  const service={
    async processBacklog(cutoff:string) {
      const client=await database.connect();let day:string|undefined;
      try {
        day=(await client.query<{day:string}>(`SELECT (created_at AT TIME ZONE 'UTC')::date::text AS day FROM public.transfer_risk_flags
          WHERE created_at<$1::timestamptz AND explanation_status<>'completed' AND explanation_attempt_count<3 ORDER BY created_at,id LIMIT 1`,[cutoff])).rows[0]?.day;
      } finally {client.release();}
      return day?service.processDay(day):{processed:0};
    },
    async processDay(day:string,limit=10) {
      if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!Number.isInteger(limit)||limit<1||limit>10) throw new Error('Invalid explanation batch');
      const until=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString(); let processed=0; let after='0';
      for(let i=0;i<limit;i++) {
        const client=await database.connect(); let destroy:Error|undefined;
        try {
          await client.query('BEGIN');
          const row=(await client.query<{id:string;source_account_id:string;rule:unknown;evidence:unknown}>(`SELECT f.id,t.source_account_id,
            jsonb_build_object('code',r.code,'version',r.version,'count',r.threshold_count,'windowSecond',r.window_second,
              'multiplier',r.threshold_multiplier,'amountPaise',r.threshold_paise::text) AS rule,f.evidence
            FROM public.transfer_risk_flags f JOIN public.fraud_rules r ON r.id=f.fraud_rule_id
            JOIN public.transfers t ON t.id=f.transfer_id WHERE f.created_at >= $1::timestamptz AND f.created_at < $2::timestamptz
            AND f.explanation_status<>'completed' AND f.explanation_attempt_count<3 AND f.id>$3
            ORDER BY f.id FOR UPDATE OF f SKIP LOCKED LIMIT 1`,[day+'T00:00:00Z',until,after])).rows[0];
          if(!row) {await client.query('ROLLBACK');return {processed};}
          after=row.id;
          const history=(await client.query<{amountPaise:string;status:string;createdAt:Date;direction:string;untrustedNote:string|null}>(
            `SELECT amount_paise::text AS "amountPaise",status,created_at AS "createdAt",
            CASE WHEN source_account_id=$1 THEN 'outgoing' ELSE 'incoming' END AS direction,
            description AS "untrustedNote" FROM public.transfers WHERE source_account_id=$1 OR destination_account_id=$1
            ORDER BY created_at DESC,id DESC LIMIT 10`,[row.source_account_id])).rows.map((item)=>({
              ...item,untrustedNote:item.untrustedNote?.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[redacted-email]')
                .replace(/\+?\d[\d ()-]{7,}\d/g,'[redacted-contact]').slice(0,200)??null,
            }));
          try {
            const parsed=riskExplanation.safeParse(await boundedCompletion(provider,'risk',{rule:row.rule,evidence:row.evidence,lastTenTransfers:history},timeoutMs));
            if(!parsed.success) throw new LlmError('LLM_INVALID_CLASSIFICATION');
            await client.query(`UPDATE public.transfer_risk_flags SET explanation=$2,explanation_label=$3,explanation_status='completed',
              explanation_attempt_count=explanation_attempt_count+1,explanation_error_code=NULL,explained_at=clock_timestamp() WHERE id=$1`,[row.id,parsed.data.explanation,parsed.data.label]);
          } catch(error) {
            await client.query(`UPDATE public.transfer_risk_flags SET explanation_status='failed',explanation_attempt_count=explanation_attempt_count+1,
              explanation_error_code=$2 WHERE id=$1`,[row.id,error instanceof LlmError?error.code:'LLM_PROVIDER_FAILURE']);
          }
          await client.query('COMMIT');processed++;
        } catch(error) {
          try{await client.query('ROLLBACK');}catch(failure){destroy=failure instanceof Error?failure:new Error('Rollback failed');}
          throw error;
        } finally {client.release(destroy);}
      }
      return {processed};
    },
  };
  return service;
}
