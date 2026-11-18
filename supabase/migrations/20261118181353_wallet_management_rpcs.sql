-- Wallet management RPCs (step 1 of closing direct balance writes).
-- ADDITIVE ONLY: creates one private helper and four public RPCs. It does not
-- revoke table privileges, change RLS, alter existing functions, or touch any
-- wallet, transaction or transfer row. The current frontend keeps working.
--
-- Contract enforced here so the browser no longer needs direct table writes:
--   * A wallet's id comes from the sequence and its owner from auth.uid().
--   * A new wallet starts with balance = opening_balance (no ledger entry).
--   * Editing details never changes balance. Opening balance/date may only be
--     corrected while the wallet has no history; afterwards the user must use
--     execute_wallet_reconciliation, which writes a ledger adjustment.
--   * A wallet with history or references cannot be deleted, only archived.
--   * The last active wallet can be neither archived nor deleted.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DO $preconditions$
DECLARE
  v_missing TEXT;
BEGIN
  IF to_regprocedure('private.require_app_access()') IS NULL THEN
    RAISE EXCEPTION 'private.require_app_access() is missing; apply the trial access migration first';
  END IF;
  SELECT string_agg(req.t || '.' || req.c, ', ') INTO v_missing
  FROM (VALUES
    ('wallets','id'), ('wallets','user_id'), ('wallets','name'), ('wallets','type'),
    ('wallets','color'), ('wallets','icon'), ('wallets','balance'),
    ('wallets','opening_balance'), ('wallets','opening_date'), ('wallets','is_archived'),
    ('wallets','notes'), ('wallets','updated_at'),
    ('transactions','wallet_id'), ('transfers','from_wallet_id'), ('transfers','to_wallet_id'),
    ('debt_payments','wallet_id'), ('bills','linked_wallet_id'),
    ('cards','default_wallet_id'), ('debts','default_wallet_id')
  ) AS req(t, c)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns col
    WHERE col.table_schema = 'public' AND col.table_name = req.t AND col.column_name = req.c
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected schema; missing columns: %', v_missing;
  END IF;
END;
$preconditions$;

-- Internal: does any ledger row point at this wallet? Counts every owner's
-- rows on purpose, so orphaning is impossible even with inconsistent data.
CREATE OR REPLACE FUNCTION private.wallet_has_history(p_wallet_id BIGINT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.transactions WHERE wallet_id = p_wallet_id)
      OR EXISTS (SELECT 1 FROM public.transfers
                 WHERE from_wallet_id = p_wallet_id OR to_wallet_id = p_wallet_id)
      OR EXISTS (SELECT 1 FROM public.debt_payments WHERE wallet_id = p_wallet_id);
$$;

-- Internal: shared input validation. Returns the normalised values.
CREATE OR REPLACE FUNCTION private.normalize_wallet_input(
  p_name TEXT, p_type TEXT, p_color TEXT, p_notes TEXT
)
RETURNS TABLE (name TEXT, type TEXT, color TEXT, icon TEXT, notes TEXT)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  name := btrim(COALESCE(p_name, ''));
  IF name = '' OR char_length(name) > 80 THEN
    RAISE EXCEPTION 'INVALID_WALLET_NAME: name must be 1-80 characters' USING ERRCODE = '22023';
  END IF;
  type := COALESCE(NULLIF(btrim(p_type), ''), 'bank');
  IF type NOT IN ('bank', 'cash', 'e-wallet') THEN
    RAISE EXCEPTION 'INVALID_WALLET_TYPE: unsupported wallet type' USING ERRCODE = '22023';
  END IF;
  color := COALESCE(NULLIF(btrim(p_color), ''), '#168EA1');
  IF color !~ '^#[0-9A-Fa-f]{6}$' THEN
    RAISE EXCEPTION 'INVALID_WALLET_COLOR: color must be #RRGGBB' USING ERRCODE = '22023';
  END IF;
  notes := NULLIF(btrim(COALESCE(p_notes, '')), '');
  IF char_length(notes) > 500 THEN
    RAISE EXCEPTION 'INVALID_WALLET_NOTES: notes must be at most 500 characters' USING ERRCODE = '22023';
  END IF;
  icon := CASE type WHEN 'cash' THEN 'fa-money-bill-wave'
                    WHEN 'e-wallet' THEN 'fa-mobile-screen'
                    ELSE 'fa-building-columns' END;
  RETURN NEXT;
END;
$$;

-- Internal: validate and round a money amount entered as an opening balance.
CREATE OR REPLACE FUNCTION private.normalize_opening_balance(p_amount NUMERIC)
RETURNS NUMERIC
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
BEGIN
  IF p_amount IS NULL THEN
    RETURN 0.00;
  END IF;
  IF p_amount::TEXT IN ('NaN', 'Infinity', '-Infinity') OR abs(p_amount) > 999999999999.99 THEN
    RAISE EXCEPTION 'INVALID_OPENING_BALANCE: amount out of range' USING ERRCODE = '22023';
  END IF;
  RETURN round(p_amount, 2);
END;
$$;

REVOKE ALL ON FUNCTION private.wallet_has_history(BIGINT),
  private.normalize_wallet_input(TEXT, TEXT, TEXT, TEXT),
  private.normalize_opening_balance(NUMERIC) FROM PUBLIC, anon, authenticated;

-- RPC 1: create a wallet owned by the caller.
CREATE OR REPLACE FUNCTION public.create_wallet(
  p_name TEXT,
  p_type TEXT DEFAULT 'bank',
  p_opening_balance NUMERIC DEFAULT 0.00,
  p_opening_date DATE DEFAULT CURRENT_DATE,
  p_color TEXT DEFAULT '#168EA1',
  p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_in RECORD;
  v_opening NUMERIC;
  v_wallet public.wallets%ROWTYPE;
BEGIN
  PERFORM private.require_app_access();
  IF auth.role() = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;
  v_user_id := auth.uid();

  SELECT * INTO v_in FROM private.normalize_wallet_input(p_name, p_type, p_color, p_notes);
  v_opening := private.normalize_opening_balance(p_opening_balance);

  -- Serialise this user's wallet changes and bound the number of wallets.
  PERFORM 1 FROM public.wallets WHERE user_id = v_user_id ORDER BY id FOR UPDATE;
  IF (SELECT count(*) FROM public.wallets WHERE user_id = v_user_id) >= 50 THEN
    RETURN jsonb_build_object('success', false, 'status', 'WALLET_LIMIT_REACHED',
      'message', 'มีกระเป๋าเงินครบจำนวนสูงสุดแล้ว (50 ใบ)');
  END IF;

  INSERT INTO public.wallets (
    user_id, name, type, color, icon, balance, opening_balance, opening_date,
    is_archived, notes, created_at, updated_at
  ) VALUES (
    v_user_id, v_in.name, v_in.type, v_in.color, v_in.icon, v_opening, v_opening,
    COALESCE(p_opening_date, CURRENT_DATE), false, v_in.notes, NOW(), NOW()
  )
  RETURNING * INTO v_wallet;

  RETURN jsonb_build_object('success', true, 'status', 'CREATED', 'wallet', to_jsonb(v_wallet));
END;
$$;

-- RPC 2: edit descriptive fields. Never changes balance once history exists.
CREATE OR REPLACE FUNCTION public.update_wallet_details(
  p_wallet_id BIGINT,
  p_name TEXT,
  p_type TEXT,
  p_color TEXT DEFAULT '#168EA1',
  p_notes TEXT DEFAULT NULL,
  p_opening_balance NUMERIC DEFAULT NULL,
  p_opening_date DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_in RECORD;
  v_wallet public.wallets%ROWTYPE;
  v_opening NUMERIC;
  v_balance_changed BOOLEAN := false;
  v_date_changed BOOLEAN := false;
BEGIN
  PERFORM private.require_app_access();
  IF auth.role() = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;
  v_user_id := auth.uid();

  SELECT * INTO v_in FROM private.normalize_wallet_input(p_name, p_type, p_color, p_notes);

  SELECT * INTO v_wallet FROM public.wallets WHERE id = p_wallet_id FOR UPDATE;
  IF NOT FOUND OR v_wallet.user_id IS NULL OR v_wallet.user_id <> v_user_id THEN
    RAISE EXCEPTION 'WALLET_NOT_FOUND: wallet not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_opening_balance IS NOT NULL THEN
    v_opening := private.normalize_opening_balance(p_opening_balance);
    v_balance_changed := v_opening <> round(v_wallet.opening_balance, 2);
  END IF;
  v_date_changed := p_opening_date IS NOT NULL
    AND p_opening_date IS DISTINCT FROM v_wallet.opening_date;

  IF (v_balance_changed OR v_date_changed) AND private.wallet_has_history(p_wallet_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'WALLET_HAS_HISTORY',
      'message', 'กระเป๋านี้มีรายการแล้ว จึงแก้ยอดตั้งต้นไม่ได้ กรุณาใช้ "ตรวจสอบยอด" เพื่อปรับยอดแทน');
  END IF;

  UPDATE public.wallets
  SET name = v_in.name,
      type = v_in.type,
      color = v_in.color,
      icon = v_in.icon,
      notes = v_in.notes,
      -- Only reachable without history: the opening balance IS the balance.
      opening_balance = CASE WHEN v_balance_changed THEN v_opening ELSE opening_balance END,
      balance = CASE WHEN v_balance_changed THEN v_opening ELSE balance END,
      opening_date = CASE WHEN v_date_changed THEN p_opening_date ELSE opening_date END,
      updated_at = NOW()
  WHERE id = p_wallet_id
  RETURNING * INTO v_wallet;

  RETURN jsonb_build_object('success', true, 'status', 'UPDATED', 'wallet', to_jsonb(v_wallet));
END;
$$;

-- RPC 3: hide or restore a wallet without touching its history.
CREATE OR REPLACE FUNCTION public.set_wallet_archived(
  p_wallet_id BIGINT,
  p_archived BOOLEAN
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_wallet public.wallets%ROWTYPE;
BEGIN
  PERFORM private.require_app_access();
  IF auth.role() = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;
  v_user_id := auth.uid();
  IF p_archived IS NULL THEN
    RAISE EXCEPTION 'INVALID_ARCHIVE_FLAG: p_archived is required' USING ERRCODE = '22023';
  END IF;

  -- Lock all of the caller's wallets in id order so two concurrent requests
  -- cannot each archive "the other" last active wallet.
  PERFORM 1 FROM public.wallets WHERE user_id = v_user_id ORDER BY id FOR UPDATE;
  SELECT * INTO v_wallet FROM public.wallets WHERE id = p_wallet_id AND user_id = v_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_NOT_FOUND: wallet not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_archived AND NOT v_wallet.is_archived AND NOT EXISTS (
    SELECT 1 FROM public.wallets
    WHERE user_id = v_user_id AND id <> p_wallet_id AND NOT is_archived
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'LAST_ACTIVE_WALLET',
      'message', 'ต้องมีกระเป๋าเงินที่ใช้งานอยู่อย่างน้อย 1 ใบ');
  END IF;

  IF v_wallet.is_archived IS DISTINCT FROM p_archived THEN
    UPDATE public.wallets SET is_archived = p_archived, updated_at = NOW()
    WHERE id = p_wallet_id
    RETURNING * INTO v_wallet;
  END IF;

  RETURN jsonb_build_object('success', true,
    'status', CASE WHEN p_archived THEN 'ARCHIVED' ELSE 'RESTORED' END,
    'wallet', to_jsonb(v_wallet));
END;
$$;

-- RPC 4: delete a wallet that nothing depends on.
CREATE OR REPLACE FUNCTION public.delete_wallet(p_wallet_id BIGINT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
  v_wallet public.wallets%ROWTYPE;
BEGIN
  PERFORM private.require_app_access();
  IF auth.role() = 'anon' OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: authenticated session required';
  END IF;
  v_user_id := auth.uid();

  PERFORM 1 FROM public.wallets WHERE user_id = v_user_id ORDER BY id FOR UPDATE;
  SELECT * INTO v_wallet FROM public.wallets WHERE id = p_wallet_id AND user_id = v_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'WALLET_NOT_FOUND: wallet not found' USING ERRCODE = 'P0002';
  END IF;

  -- The wallet row is locked, and every financial RPC locks it before
  -- writing, so no ledger row can appear between this check and the DELETE.
  IF private.wallet_has_history(p_wallet_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'WALLET_HAS_HISTORY',
      'message', 'กระเป๋านี้มีประวัติรายการ จึงลบไม่ได้ สามารถซ่อนกระเป๋าแทนได้');
  END IF;

  IF EXISTS (SELECT 1 FROM public.bills WHERE linked_wallet_id = p_wallet_id)
     OR EXISTS (SELECT 1 FROM public.cards WHERE default_wallet_id = p_wallet_id)
     OR EXISTS (SELECT 1 FROM public.debts WHERE default_wallet_id = p_wallet_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'WALLET_REFERENCED',
      'message', 'กระเป๋านี้ถูกตั้งเป็นบัญชีเริ่มต้นของบิล บัตร หรือหนี้ กรุณาเปลี่ยนบัญชีเริ่มต้นก่อน หรือซ่อนกระเป๋าแทน');
  END IF;

  IF NOT v_wallet.is_archived AND NOT EXISTS (
    SELECT 1 FROM public.wallets
    WHERE user_id = v_user_id AND id <> p_wallet_id AND NOT is_archived
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'LAST_ACTIVE_WALLET',
      'message', 'ต้องมีกระเป๋าเงินที่ใช้งานอยู่อย่างน้อย 1 ใบ');
  END IF;

  DELETE FROM public.wallets WHERE id = p_wallet_id;

  RETURN jsonb_build_object('success', true, 'status', 'DELETED', 'wallet_id', p_wallet_id);
END;
$$;

REVOKE ALL ON FUNCTION
  public.create_wallet(TEXT, TEXT, NUMERIC, DATE, TEXT, TEXT),
  public.update_wallet_details(BIGINT, TEXT, TEXT, TEXT, TEXT, NUMERIC, DATE),
  public.set_wallet_archived(BIGINT, BOOLEAN),
  public.delete_wallet(BIGINT)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.create_wallet(TEXT, TEXT, NUMERIC, DATE, TEXT, TEXT),
  public.update_wallet_details(BIGINT, TEXT, TEXT, TEXT, TEXT, NUMERIC, DATE),
  public.set_wallet_archived(BIGINT, BOOLEAN),
  public.delete_wallet(BIGINT)
  TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
