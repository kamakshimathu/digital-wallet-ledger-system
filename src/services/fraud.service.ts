import type { PoolClient } from 'pg';
import type { TransferInput } from '../domain/transfer.js';
import type { AccountRow } from '../repositories/transfer.repository.js';
import { activeFraudRules, fraudSql, type FraudRule } from '../repositories/fraud.repository.js';

export type FraudMatch = { rule: FraudRule; evidence: Record<string, unknown> };
export type FraudEvaluator = (client: PoolClient, input: TransferInput, accounts: Map<string, AccountRow>) => Promise<FraudMatch[]>;
export function createFraudEvaluator(): FraudEvaluator {
  return async (client, input, accounts) => {
    if (accounts.get(input.sourceAccountId)!.kind !== 'user_wallet') return [];
    const at = (await client.query<{ at: Date }>('SELECT clock_timestamp() AS at')).rows[0]!.at.toISOString();
    const rules = await activeFraudRules(client); const matches: FraudMatch[] = [];
    for (const rule of rules) {
      let triggered = false; let facts: Record<string, unknown> = {};
      if (rule.code === 'velocity') {
        const row = (await client.query<{ prior_count: string }>(fraudSql.velocity,[input.sourceAccountId,at,rule.window_second])).rows[0]!;
        triggered = BigInt(row.prior_count)+1n > BigInt(rule.threshold_count!);
        facts = { priorCount: row.prior_count, includingCurrent: (BigInt(row.prior_count)+1n).toString(), thresholdCount: rule.threshold_count, windowSecond: rule.window_second };
      } else if (rule.code === 'amount_spike') {
        const row = (await client.query<{ sample_count: string; total_paise: string }>(fraudSql.spike,[input.sourceAccountId,at,rule.window_second])).rows[0]!;
        triggered = BigInt(row.sample_count)>0n && BigInt(input.amountPaise)*BigInt(row.sample_count) > BigInt(rule.threshold_multiplier!)*BigInt(row.total_paise);
        facts = { sampleCount: row.sample_count, totalPaise: row.total_paise, multiplier: rule.threshold_multiplier, windowSecond: rule.window_second, amountPaise: input.amountPaise };
      } else if (rule.code === 'new_payee_large' && accounts.get(input.destinationAccountId)!.owner_user_id !== null && BigInt(input.amountPaise)>BigInt(rule.threshold_paise!)) {
        const known = (await client.query<{ known: boolean }>(fraudSql.payee,[input.sourceAccountId,accounts.get(input.destinationAccountId)!.owner_user_id])).rows[0]!.known;
        triggered = !known; facts = { firstPostedPayee: !known, amountPaise: input.amountPaise, thresholdPaise: rule.threshold_paise };
      }
      if (triggered) matches.push({ rule, evidence: { ...facts, evaluatedAt: at, ruleCode: rule.code, ruleVersion: rule.version } });
    }
    return matches;
  };
}
