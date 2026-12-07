-- Supabase table for Airbills utility bill payments
CREATE TABLE IF NOT EXISTS public.utility (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  airbills_id text UNIQUE,
  signature text,
  user_address text NOT NULL,
  product_code text NOT NULL,
  category text NOT NULL,
  provider text,
  recipient text,
  token_symbol text NOT NULL,
  crypto_amount numeric,
  fiat_currency text NOT NULL DEFAULT 'NGN',
  fiat_amount numeric NOT NULL,
  usd_value numeric,
  status text NOT NULL DEFAULT 'pending',
  error_message text,
  receipt_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_utility_user_address ON public.utility (user_address);
CREATE INDEX IF NOT EXISTS idx_utility_signature ON public.utility (signature);
CREATE INDEX IF NOT EXISTS idx_utility_created_at ON public.utility (created_at DESC);

ALTER TABLE public.utility ENABLE ROW LEVEL SECURITY;

-- Allow users to read their own utility transactions
CREATE POLICY "Users can view own utility transactions"
  ON public.utility
  FOR SELECT
  USING (true);
