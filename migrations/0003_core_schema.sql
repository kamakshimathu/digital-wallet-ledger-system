CREATE TABLE public.users (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email TEXT NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) > 0),
  display_name TEXT NOT NULL CHECK (length(btrim(display_name)) > 0),
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE public.accounts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_user_id BIGINT REFERENCES public.users(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('user_wallet', 'system')),
  system_code TEXT UNIQUE,
  name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  normal_side TEXT NOT NULL DEFAULT 'credit' CHECK (normal_side IN ('debit', 'credit')),
  balance_paise BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT account_ownership CHECK (
    (kind = 'user_wallet' AND owner_user_id IS NOT NULL AND system_code IS NULL AND normal_side = 'credit') OR
    (kind = 'system' AND owner_user_id IS NULL AND system_code IS NOT NULL AND length(btrim(system_code)) > 0)
  ),
  CONSTRAINT wallet_nonnegative CHECK (kind <> 'user_wallet' OR balance_paise >= 0)
);
CREATE INDEX accounts_owner_statement ON public.accounts(owner_user_id, id);

CREATE TABLE public.idempotency_keys (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  key UUID NOT NULL,
  request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  method TEXT NOT NULL DEFAULT 'POST' CHECK (method = 'POST'),
  path TEXT NOT NULL CHECK (left(path, 1) = '/'),
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed')),
  response_status_code SMALLINT CHECK (response_status_code BETWEEN 200 AND 599),
  response_body BYTEA,
  response_content_type TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  UNIQUE (user_id, key),
  UNIQUE (id, user_id),
  CONSTRAINT idempotency_response_shape CHECK (
    (status = 'processing' AND response_status_code IS NULL AND response_body IS NULL AND response_content_type IS NULL AND completed_at IS NULL) OR
    (status = 'completed' AND response_status_code IS NOT NULL AND response_body IS NOT NULL AND response_content_type IS NOT NULL AND completed_at IS NOT NULL)
  )
);

CREATE TABLE public.transfers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  requested_by_user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  idempotency_key_id BIGINT NOT NULL UNIQUE,
  source_account_id BIGINT NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  destination_account_id BIGINT NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
  kind TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment', 'reversal')),
  reversal_of_transfer_id BIGINT REFERENCES public.transfers(id) ON DELETE RESTRICT,
  description TEXT CHECK (length(description) <= 500),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'held', 'posted', 'rejected')),
  event_sequence BIGINT NOT NULL DEFAULT 0 CHECK (event_sequence >= 0),
  actor_user_id BIGINT REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user', 'admin', 'worker', 'system')),
  action TEXT NOT NULL DEFAULT 'create' CHECK (action IN ('create', 'hold', 'post', 'release', 'reject', 'release_failed')),
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  posted_at TIMESTAMPTZ,
  FOREIGN KEY (idempotency_key_id, requested_by_user_id) REFERENCES public.idempotency_keys(id, user_id) ON DELETE RESTRICT,
  CHECK (source_account_id <> destination_account_id),
  CHECK ((kind = 'reversal') = (reversal_of_transfer_id IS NOT NULL)),
  CHECK (reversal_of_transfer_id IS NULL OR reversal_of_transfer_id <> id),
  CHECK ((status = 'posted') = (posted_at IS NOT NULL)),
  CHECK ((actor_kind IN ('user', 'admin')) = (actor_user_id IS NOT NULL))
);
CREATE UNIQUE INDEX transfers_one_effective_reversal ON public.transfers(reversal_of_transfer_id)
  WHERE reversal_of_transfer_id IS NOT NULL AND status IN ('pending', 'held', 'posted');
CREATE INDEX transfers_source_history ON public.transfers(source_account_id, created_at DESC, id DESC);
CREATE INDEX transfers_destination_history ON public.transfers(destination_account_id, created_at DESC, id DESC);
CREATE INDEX transfers_request_history ON public.transfers(requested_by_user_id, created_at DESC, id DESC);

CREATE TABLE public.ledger_entries (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id BIGINT NOT NULL REFERENCES public.transfers(id) ON DELETE RESTRICT,
  account_id BIGINT NOT NULL REFERENCES public.accounts(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
-- Multiple entries of the same direction/account are intentional, including split postings.
CREATE INDEX ledger_entries_transfer ON public.ledger_entries(transfer_id);
CREATE INDEX ledger_entries_statement ON public.ledger_entries(account_id, created_at DESC, id DESC);

CREATE TABLE public.transfer_status_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transfer_id BIGINT NOT NULL REFERENCES public.transfers(id) ON DELETE RESTRICT,
  sequence_number BIGINT NOT NULL CHECK (sequence_number >= 0),
  from_status TEXT CHECK (from_status IN ('pending', 'held', 'posted', 'rejected')),
  to_status TEXT NOT NULL CHECK (to_status IN ('pending', 'held', 'posted', 'rejected')),
  action TEXT NOT NULL,
  actor_user_id BIGINT REFERENCES public.users(id) ON DELETE RESTRICT,
  actor_kind TEXT NOT NULL,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (transfer_id, sequence_number)
);
