-- Partner & Developer API Dashboard tables
CREATE TABLE IF NOT EXISTS public.partners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  email text UNIQUE NOT NULL,
  password_hash text,
  webhook_url text,
  webhook_secret text,
  fee_bps integer NOT NULL DEFAULT 50,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.partner_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES public.partners(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT 'Default Key',
  key_prefix text NOT NULL,
  key_hash text UNIQUE NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.partner_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id uuid NOT NULL REFERENCES public.partners(id) ON DELETE CASCADE,
  order_id text UNIQUE NOT NULL,
  reference text,
  token_symbol text NOT NULL DEFAULT 'USDC',
  crypto_amount numeric,
  fiat_currency text NOT NULL DEFAULT 'NGN',
  fiat_amount numeric,
  bank_code text,
  account_number text,
  account_name text,
  deposit_address text,
  signature text,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_partner_api_keys_hash ON public.partner_api_keys (key_hash);
CREATE INDEX IF NOT EXISTS idx_partner_api_keys_partner ON public.partner_api_keys (partner_id);
CREATE INDEX IF NOT EXISTS idx_partner_tx_partner ON public.partner_transactions (partner_id, created_at DESC);

ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.partner_transactions ENABLE ROW LEVEL SECURITY;
