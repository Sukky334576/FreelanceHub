-- A small logo picture for each wallet, chosen by its owner.
-- ADDITIVE ONLY: one nullable column, one check on that column and one RPC.
-- No existing function, grant, policy, balance or ledger row changes.
-- The browser shrinks the picture to 144x144 first; the limit here is a backstop,
-- and only raster formats are accepted (an SVG could carry script).
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DO $preconditions$
BEGIN
  IF to_regprocedure('private.require_app_access()') IS NULL THEN
    RAISE EXCEPTION 'private.require_app_access() is missing; apply the trial access migration first';
  END IF;
END;
$preconditions$;

ALTER TABLE public.wallets ADD COLUMN IF NOT EXISTS logo TEXT;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.wallets'::regclass AND conname = 'wallets_logo_small_image'
  ) THEN
    ALTER TABLE public.wallets ADD CONSTRAINT wallets_logo_small_image CHECK (
      logo IS NULL OR (
        char_length(logo) <= 40000
        AND logo ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$'
      )
    );
  END IF;
END;
$constraint$;

-- Set or clear (NULL) the logo of a wallet owned by the caller.
CREATE OR REPLACE FUNCTION public.set_wallet_logo(p_wallet_id BIGINT, p_logo TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_logo TEXT := NULLIF(p_logo, '');
  v_wallet public.wallets%ROWTYPE;
BEGIN
  PERFORM private.require_app_access();
  IF auth.role() = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;
  v_user_id := auth.uid();

  IF v_logo IS NOT NULL AND (
    char_length(v_logo) > 40000
    OR v_logo !~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$'
  ) THEN
    RAISE EXCEPTION 'INVALID_WALLET_LOGO: expected a small PNG, JPEG or WebP picture' USING ERRCODE = '22023';
  END IF;

  UPDATE public.wallets SET logo = v_logo, updated_at = NOW()
  WHERE id = p_wallet_id AND user_id = v_user_id
  RETURNING * INTO v_wallet;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_NOT_FOUND: wallet not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object('success', true, 'status', 'UPDATED', 'wallet', to_jsonb(v_wallet));
END;
$$;

REVOKE ALL ON FUNCTION public.set_wallet_logo(BIGINT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_wallet_logo(BIGINT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
