/** Full-ledger checks: MVCC supplies the cutoff, never a timestamp WHERE filter. */
export const reconciliationQueries = {
  global: {
    sql: `SELECT $1::timestamptz AS snapshot_at, count(*)::text AS entry_count,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'),0)::text AS debit,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'),0)::text AS credit,
      (SELECT count(*)::text FROM public.accounts) AS account_count,
      (SELECT count(*)::text FROM public.transfers) AS transfer_count
      FROM public.ledger_entries`,
    parameters: (snapshot: string) => [snapshot],
  },
  transfer: {
    sql: `SELECT 'transfer_balance' AS issue_type, NULL::text AS account_id, transfer_id::text,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'),0)::text AS expected_paise,
      coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'),0)::text AS actual_paise,
      jsonb_build_object('snapshotAt',$1::text,'entryCount',count(*)::text) AS detail
      FROM public.ledger_entries GROUP BY transfer_id
      HAVING coalesce(sum(amount_paise) FILTER (WHERE direction = 'debit'),0)
        <> coalesce(sum(amount_paise) FILTER (WHERE direction = 'credit'),0)`,
    parameters: (snapshot: string) => [snapshot],
  },
  balance: {
    sql: `SELECT 'stored_balance' AS issue_type, a.id::text AS account_id, NULL::text AS transfer_id,
      ($1::bigint + coalesce(sum(CASE WHEN e.direction = a.normal_side THEN e.amount_paise::numeric
        ELSE -e.amount_paise::numeric END),0))::text AS expected_paise, a.balance_paise::text AS actual_paise,
      jsonb_build_object('kind',a.kind,'normalSide',a.normal_side,'openingPaise',$1::text) AS detail
      FROM public.accounts a LEFT JOIN public.ledger_entries e ON e.account_id = a.id
      GROUP BY a.id HAVING a.balance_paise::numeric <> $1::bigint + coalesce(sum(
        CASE WHEN e.direction = a.normal_side THEN e.amount_paise::numeric ELSE -e.amount_paise::numeric END),0)`,
    parameters: (_snapshot: string) => ['0'],
  },
  overdraft: {
    sql: `SELECT 'wallet_overdraft' AS issue_type, a.id::text AS account_id, NULL::text AS transfer_id,
      '0'::text AS expected_paise, coalesce(sum(CASE WHEN e.direction = a.normal_side
        THEN e.amount_paise::numeric ELSE -e.amount_paise::numeric END),0)::text AS actual_paise,
      jsonb_build_object('ownerUserId',a.owner_user_id::text) AS detail
      FROM public.accounts a LEFT JOIN public.ledger_entries e ON e.account_id = a.id
      WHERE a.kind = $1 AND a.owner_user_id IS NOT NULL GROUP BY a.id
      HAVING coalesce(sum(CASE WHEN e.direction = a.normal_side THEN e.amount_paise::numeric ELSE -e.amount_paise::numeric END),0) < 0`,
    parameters: (_snapshot: string) => ['user_wallet'],
  },
  orphan: {
    sql: `WITH counts AS (
      SELECT transfer_id, count(*) AS entry_count FROM public.ledger_entries GROUP BY transfer_id
    )
    SELECT 'transfer_lifecycle' AS issue_type, NULL::text AS account_id, t.id::text AS transfer_id,
      NULL::text AS expected_paise, NULL::text AS actual_paise,
      jsonb_build_object('status',t.status,'entryCount',coalesce(c.entry_count,0)::text,
        'violation',CASE WHEN t.status = $1 THEN 'posted_missing_required_entries'
          WHEN t.status = $2 THEN 'uncommitted_pending_state' ELSE 'nonposting_state_has_entries' END) AS detail
    FROM public.transfers t LEFT JOIN counts c ON c.transfer_id = t.id
    WHERE (t.status = $1 AND coalesce(c.entry_count,0) < 2) OR t.status = $2
      OR (t.status = ANY($3::text[]) AND coalesce(c.entry_count,0) <> 0)
    UNION ALL
    SELECT 'orphan_entry', NULL::text, NULL::text, NULL::text, NULL::text,
      jsonb_build_object('entryId',e.id::text,'missingTransferId',e.transfer_id::text)
    FROM public.ledger_entries e LEFT JOIN public.transfers t ON t.id = e.transfer_id WHERE t.id IS NULL
    UNION ALL
    SELECT 'orphan_account', NULL::text, NULL::text, NULL::text, NULL::text,
      jsonb_build_object('entryId',e.id::text,'missingAccountId',e.account_id::text)
    FROM public.ledger_entries e LEFT JOIN public.accounts a ON a.id = e.account_id WHERE a.id IS NULL`,
    parameters: (_snapshot: string) => ['posted', 'pending', ['held', 'rejected']],
  },
};
