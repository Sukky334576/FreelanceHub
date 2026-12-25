-- Total received for a job so far, typed in by the owner (deposits included).
-- The app already reads this column; the deployed table was missing it.
-- Additive only: no existing value changes and wallet balances are not involved.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';
ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(14, 2) DEFAULT 0.00;
NOTIFY pgrst, 'reload schema';
