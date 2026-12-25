'use strict';
// Regression tests for supabase/migrations/20261118181353_wallet_management_rpcs.sql
// Real PostgreSQL SQL in a disposable PGlite database (single connection; this
// is not a native multi-connection concurrency benchmark).
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const migration = read('supabase/migrations/20261118181353_wallet_management_rpcs.sql');
const logoMigration = read('supabase/migrations/' + fs.readdirSync(path.join(root, 'supabase/migrations')).find(f => f.endsWith('_wallet_logo.sql')));

const userA = '11111111-1111-1111-1111-111111111111';
const userB = '22222222-2222-2222-2222-222222222222';
const pending = '33333333-3333-3333-3333-333333333333';
const newRpcs = ['create_wallet', 'update_wallet_details', 'set_wallet_archived', 'delete_wallet'];
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('PASS: ' + name); }

async function database() {
  const pg = new PGlite();
  await pg.exec(`
    CREATE SCHEMA auth; CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz,
      raw_user_meta_data jsonb DEFAULT '{}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT coalesce(nullif(current_setting('request.jwt.claim.role',true),''),'anon') $$;
    GRANT USAGE ON SCHEMA auth TO authenticated,anon;
    GRANT EXECUTE ON FUNCTION auth.uid(),auth.role() TO authenticated,anon;
  `);
  await pg.exec(read('supabase_migration_v2.sql'));
  await pg.exec(read('supabase_schema_upgrade.sql'));
  await pg.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES ($1,now()),($2,now())', [userA, userB]);
  await pg.exec(read('supabase/migrations/20261024034124_trial_access_approval.sql'));
  await pg.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES ($1,now())', [pending]);
  await pg.exec(read('supabase/migrations/20261024040756_harden_legacy_auth_helpers.sql'));
  await pg.exec(read('supabase/migrations/20261025022848_repair_transfer_date_column.sql'));
  await pg.exec(read('supabase/migrations/20261025023954_align_transaction_type_constraint.sql'));
  return pg;
}
async function as(pg, user, role = 'authenticated') {
  await pg.exec('RESET ROLE');
  await pg.query("SELECT set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)", [user || '', role]);
  await pg.exec('SET ROLE ' + role);
}
async function admin(pg, sql, params) {
  await pg.exec('RESET ROLE');
  return (await pg.query(sql, params)).rows;
}
const rpc = async (pg, sql, params) => (await pg.query('SELECT ' + sql + ' AS result', params)).rows[0].result;
const wallets = pg => admin(pg, `SELECT id,user_id,name,type,color,icon,balance::text,opening_balance::text,
  opening_date::text,is_archived,notes FROM wallets ORDER BY id`);
const wallet = async (pg, id) => (await wallets(pg)).find(w => Number(w.id) === Number(id));
const ledger = pg => admin(pg, 'SELECT id,user_id,type,amount::text,wallet_id FROM transactions ORDER BY id');
async function snapshot(pg) {
  return {
    functions: await admin(pg, `SELECT p.oid::regprocedure::text AS signature, md5(pg_get_functiondef(p.oid)) AS hash,
        p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS config
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname IN ('public','private') AND p.prokind='f' ORDER BY 1`),
    grants: await admin(pg, `SELECT table_name,grantee,privilege_type FROM information_schema.role_table_grants
      WHERE table_schema='public' ORDER BY 1,2,3`),
    policies: await admin(pg, `SELECT tablename,policyname,permissive,cmd,qual,with_check FROM pg_policies
      WHERE schemaname='public' ORDER BY 1,2`),
    rls: await admin(pg, `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
      WHERE relnamespace='public'::regnamespace AND relkind='r' ORDER BY 1`),
    wallets: await wallets(pg),
    ledger: await ledger(pg)
  };
}
const isNew = f => /^(create_wallet|update_wallet_details|set_wallet_archived|delete_wallet)\(/.test(f.signature) ||
  /^private\.(wallet_has_history|normalize_wallet_input|normalize_opening_balance)\(/.test(f.signature);

(async () => {
  const pg = await database();
  let seedA, seedB;
  try {
    await test('migration is additive: existing functions, grants, RLS, policies and rows are untouched; rerun is a no-op', async () => {
      [seedA, seedB] = (await admin(pg, `INSERT INTO wallets(user_id,name,balance,opening_balance)
        VALUES ($1,'กสิกร',1000,1000),($2,'Other user',42,42) RETURNING id`, [userA, userB])).map(r => Number(r.id));
      const before = await snapshot(pg);
      await pg.exec(migration);
      const after = await snapshot(pg);
      assert.deepEqual(after.functions.filter(f => !isNew(f)), before.functions);
      assert.equal(after.functions.filter(isNew).length, 7);
      const { functions: _a, ...restAfter } = after, { functions: _b, ...restBefore } = before;
      assert.deepEqual(restAfter, restBefore);
      await pg.exec(migration);
      assert.deepEqual(await snapshot(pg), after);
    });

    await test('migration aborts without changes when the approval guard is missing', async () => {
      const bare = new PGlite();
      try {
        await assert.rejects(bare.exec(migration), /require_app_access\(\) is missing/);
        await bare.exec('ROLLBACK');
        const rows = (await bare.query("SELECT count(*)::int n FROM pg_proc WHERE proname = ANY($1)", [newRpcs])).rows;
        assert.equal(rows[0].n, 0);
      } finally { await bare.close(); }
    });

    await test('only authenticated may execute the RPCs; private helpers are not callable from the API roles', async () => {
      const rows = await admin(pg, `SELECT p.proname, n.nspname, p.prosecdef,
          has_function_privilege('anon',p.oid,'EXECUTE') anon_x,
          has_function_privilege('authenticated',p.oid,'EXECUTE') auth_x
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE p.proname = ANY($1)`, [newRpcs.concat(['wallet_has_history', 'normalize_wallet_input', 'normalize_opening_balance'])]);
      assert.equal(rows.length, 7);
      for (const r of rows) {
        assert.equal(r.anon_x, false, r.proname);
        assert.equal(r.auth_x, r.nspname === 'public', r.proname);
        assert.equal(r.prosecdef, r.nspname === 'public', r.proname);
      }
    });

    await test('anonymous and unapproved users are rejected by every RPC without side effects', async () => {
      const before = await snapshot(pg);
      const calls = [
        ["public.create_wallet('x')", []],
        ["public.update_wallet_details($1,'x','bank')", [seedA]],
        ['public.set_wallet_archived($1,true)', [seedA]],
        ['public.delete_wallet($1)', [seedA]]
      ];
      for (const [sql, params] of calls) {
        await as(pg, null, 'anon');
        await assert.rejects(rpc(pg, sql, params), e => e.code === '42501', 'anon ' + sql);
        await as(pg, pending);
        await assert.rejects(rpc(pg, sql, params), /ACCESS_NOT_APPROVED/, 'pending ' + sql);
      }
      assert.deepEqual(await snapshot(pg), before);
    });

    let created;
    await test('create_wallet assigns a sequence id and the caller as owner, sets balance = opening balance, writes no ledger row', async () => {
      const ledgerBefore = await ledger(pg);
      await as(pg, userA);
      const result = await rpc(pg, "public.create_wallet('  เงินสด  ','cash',1234.567,'2026-11-01','#AABBCC','  หมายเหตุ  ')");
      assert.equal(result.success, true); assert.equal(result.status, 'CREATED');
      created = Number(result.wallet.id);
      assert(created > Math.max(seedA, seedB));
      const row = await wallet(pg, created);
      assert.deepEqual(row, { id: row.id, user_id: userA, name: 'เงินสด', type: 'cash', color: '#AABBCC',
        icon: 'fa-money-bill-wave', balance: '1234.57', opening_balance: '1234.57', opening_date: '2026-11-01',
        is_archived: false, notes: 'หมายเหตุ' });
      assert.deepEqual(await ledger(pg), ledgerBefore);
      // Defaults.
      await as(pg, userA);
      const d = (await rpc(pg, "public.create_wallet('ค่าเริ่มต้น')")).wallet;
      assert.equal(d.type, 'bank'); assert.equal(Number(d.balance), 0); assert.equal(Number(d.opening_balance), 0);
      assert.equal(d.color, '#168EA1'); assert.equal(d.notes, null);
      await admin(pg, 'DELETE FROM wallets WHERE id=$1', [d.id]);
    });

    await test('invalid input is rejected with 22023 and nothing is written', async () => {
      const before = await wallets(pg);
      await as(pg, userA);
      const bad = [
        "public.create_wallet('   ')",
        "public.create_wallet(NULL)",
        `public.create_wallet('${'ก'.repeat(81)}')`,
        "public.create_wallet('x','crypto')",
        "public.create_wallet('x','bank','NaN'::numeric)",
        "public.create_wallet('x','bank',1e13)",
        "public.create_wallet('x','bank',0,CURRENT_DATE,'red')",
        `public.create_wallet('x','bank',0,CURRENT_DATE,'#168EA1','${'n'.repeat(501)}')`,
        `public.update_wallet_details(${seedA},'','bank')`,
        `public.update_wallet_details(${seedA},'x','bank','#168EA1',NULL,'NaN'::numeric)`,
        `public.set_wallet_archived(${seedA},NULL)`
      ];
      for (const sql of bad) await assert.rejects(rpc(pg, sql), e => e.code === '22023', sql);
      assert.deepEqual(await wallets(pg), before);
    });

    await test('update_wallet_details changes descriptive fields only and never the balance', async () => {
      await admin(pg, 'UPDATE wallets SET balance=1300 WHERE id=$1', [seedA]); // balance moved away from opening
      await as(pg, userA);
      const result = await rpc(pg, "public.update_wallet_details($1,'กสิกร หลัก','e-wallet','#112233','โน้ต')", [seedA]);
      assert.equal(result.status, 'UPDATED');
      const row = await wallet(pg, seedA);
      assert.equal(row.name, 'กสิกร หลัก'); assert.equal(row.type, 'e-wallet'); assert.equal(row.icon, 'fa-mobile-screen');
      assert.equal(row.color, '#112233'); assert.equal(row.notes, 'โน้ต');
      assert.equal(row.balance, '1300.00'); assert.equal(row.opening_balance, '1000.00');
      // Re-sending the unchanged opening values is not a "change".
      await as(pg, userA);
      const same = await rpc(pg, "public.update_wallet_details($1,'กสิกร','bank','#168EA1',NULL,1000.00,$2::date)", [seedA, row.opening_date]);
      assert.equal(same.status, 'UPDATED');
      assert.equal((await wallet(pg, seedA)).balance, '1300.00');
    });

    await test('opening balance and date can be corrected only while the wallet has no history', async () => {
      await as(pg, userA);
      let result = await rpc(pg, "public.update_wallet_details($1,'เงินสด','cash','#AABBCC',NULL,500,'2026-10-15')", [created]);
      assert.equal(result.status, 'UPDATED');
      let row = await wallet(pg, created);
      assert.equal(row.balance, '500.00'); assert.equal(row.opening_balance, '500.00'); assert.equal(row.opening_date, '2026-10-15');
      // Changing only the date must not reset a balance.
      await as(pg, userA);
      await rpc(pg, "public.update_wallet_details($1,'เงินสด','cash','#AABBCC',NULL,NULL,'2026-10-16')", [created]);
      row = await wallet(pg, created);
      assert.equal(row.balance, '500.00'); assert.equal(row.opening_date, '2026-10-16');

      // Give it history through the real transaction RPC.
      await as(pg, userA);
      await rpc(pg, "public.execute_create_transaction('2026-11-02','รายจ่าย','เบ็ดเตล็ด',100,'กาแฟ',NULL,$1,NULL,NULL,'wallet-mgmt-1')", [created]);
      assert.equal((await wallet(pg, created)).balance, '400.00');
      const before = await wallets(pg);
      await as(pg, userA);
      result = await rpc(pg, "public.update_wallet_details($1,'เปลี่ยนชื่อ','cash','#AABBCC',NULL,9999)", [created]);
      assert.equal(result.success, false); assert.equal(result.status, 'WALLET_HAS_HISTORY');
      await as(pg, userA);
      result = await rpc(pg, "public.update_wallet_details($1,'เปลี่ยนชื่อ','cash','#AABBCC',NULL,NULL,'2020-01-01')", [created]);
      assert.equal(result.status, 'WALLET_HAS_HISTORY');
      assert.deepEqual(await wallets(pg), before); // refusal is all-or-nothing, the rename is not applied either
      // Renaming alone still works with history.
      await as(pg, userA);
      result = await rpc(pg, "public.update_wallet_details($1,'เงินสดติดตัว','cash','#AABBCC')", [created]);
      assert.equal(result.status, 'UPDATED');
      assert.equal((await wallet(pg, created)).balance, '400.00');
    });

    await test('a balance correction goes through reconciliation and leaves a ledger adjustment', async () => {
      const count = (await ledger(pg)).length;
      await as(pg, userA);
      const result = await rpc(pg, "public.execute_wallet_reconciliation($1,400,450,'นับเงินจริง','2026-11-03')", [created]);
      assert.equal(result.success, true); assert.equal(Number(result.diff), 50);
      const rows = await ledger(pg);
      assert.equal(rows.length, count + 1);
      const adj = rows[rows.length - 1];
      assert.equal(adj.type, 'ปรับยอดเงิน'); assert.equal(adj.amount, '50.00'); assert.equal(Number(adj.wallet_id), created);
      assert.equal((await wallet(pg, created)).balance, '450.00');
    });

    await test('another user cannot see, edit, archive or delete a wallet; errors do not distinguish missing from foreign', async () => {
      const before = await snapshot(pg);
      await as(pg, userA);
      for (const id of [seedB, 987654321]) {
        await assert.rejects(rpc(pg, "public.update_wallet_details($1,'hack','bank')", [id]), /WALLET_NOT_FOUND: wallet not found$/);
        await assert.rejects(rpc(pg, 'public.set_wallet_archived($1,true)', [id]), /WALLET_NOT_FOUND: wallet not found$/);
        await assert.rejects(rpc(pg, 'public.delete_wallet($1)', [id]), /WALLET_NOT_FOUND: wallet not found$/);
      }
      assert.deepEqual(await snapshot(pg), before);
    });

    await test('delete_wallet refuses wallets with transaction, transfer or debt-payment history', async () => {
      await as(pg, userA);
      const viaTransfer = Number((await rpc(pg, "public.create_wallet('ปลายทางโอน')")).wallet.id);
      await as(pg, userA);
      await rpc(pg, "public.execute_wallet_transfer($1,$2,200,0,'2026-11-04','ทดสอบ')", [seedA, viaTransfer]);
      await as(pg, userA);
      const viaDebt = Number((await rpc(pg, "public.create_wallet('จ่ายหนี้')")).wallet.id);
      // A debt payment row is the only history for this wallet (inserted as owner to isolate that branch).
      await admin(pg, `WITH new_debt AS (INSERT INTO debts(user_id,name) VALUES ($1,'หนี้ทดสอบ') RETURNING id)
        INSERT INTO debt_payments(user_id,debt_id,wallet_id,amount) SELECT $1,id,$2,10 FROM new_debt`, [userA, viaDebt]);
      const before = await snapshot(pg);
      for (const id of [created, viaTransfer, seedA, viaDebt]) {
        await as(pg, userA);
        const result = await rpc(pg, 'public.delete_wallet($1)', [id]);
        assert.equal(result.success, false, String(id)); assert.equal(result.status, 'WALLET_HAS_HISTORY', String(id));
      }
      assert.deepEqual(await snapshot(pg), before);
    });

    await test('delete_wallet refuses a wallet that a bill, card or debt points at, then deletes it once unreferenced', async () => {
      await as(pg, userA);
      const id = Number((await rpc(pg, "public.create_wallet('ชั่วคราว')")).wallet.id);
      const [card] = await admin(pg, "INSERT INTO cards(user_id,name,issuer,default_wallet_id) VALUES ($1,'บัตร','KBank',$2) RETURNING id", [userA, id]);
      await as(pg, userA);
      let result = await rpc(pg, 'public.delete_wallet($1)', [id]);
      assert.equal(result.status, 'WALLET_REFERENCED');
      assert(await wallet(pg, id));
      await admin(pg, 'UPDATE cards SET default_wallet_id=NULL WHERE id=$1', [card.id]);
      await admin(pg, 'UPDATE debts SET default_wallet_id=$2 WHERE user_id=$1', [userA, id]);
      await as(pg, userA);
      assert.equal((await rpc(pg, 'public.delete_wallet($1)', [id])).status, 'WALLET_REFERENCED');
      await admin(pg, 'UPDATE debts SET default_wallet_id=NULL WHERE user_id=$1', [userA]);
      const ledgerBefore = await ledger(pg), others = (await wallets(pg)).filter(w => Number(w.id) !== id);
      await as(pg, userA);
      result = await rpc(pg, 'public.delete_wallet($1)', [id]);
      assert.equal(result.success, true); assert.equal(result.status, 'DELETED');
      assert.deepEqual(await wallets(pg), others);
      assert.deepEqual(await ledger(pg), ledgerBefore);
    });

    await test('set_wallet_archived hides and restores without touching balance or history, and is idempotent', async () => {
      const ledgerBefore = await ledger(pg), row = await wallet(pg, created);
      await as(pg, userA);
      let result = await rpc(pg, 'public.set_wallet_archived($1,true)', [created]);
      assert.equal(result.status, 'ARCHIVED'); assert.equal(result.wallet.is_archived, true);
      await as(pg, userA);
      assert.equal((await rpc(pg, 'public.set_wallet_archived($1,true)', [created])).status, 'ARCHIVED');
      assert.deepEqual(await wallet(pg, created), { ...row, is_archived: true });
      await as(pg, userA);
      result = await rpc(pg, 'public.set_wallet_archived($1,false)', [created]);
      assert.equal(result.status, 'RESTORED');
      assert.deepEqual(await wallet(pg, created), row);
      assert.deepEqual(await ledger(pg), ledgerBefore);
    });

    await test('the last active wallet can be neither archived nor deleted', async () => {
      // userB owns exactly one wallet with no history.
      const before = await wallets(pg);
      await as(pg, userB);
      assert.equal((await rpc(pg, 'public.set_wallet_archived($1,true)', [seedB])).status, 'LAST_ACTIVE_WALLET');
      await as(pg, userB);
      assert.equal((await rpc(pg, 'public.delete_wallet($1)', [seedB])).status, 'LAST_ACTIVE_WALLET');
      assert.deepEqual(await wallets(pg), before);
      // With a second active wallet the first may go; an archived wallet does not count as active.
      await as(pg, userB);
      const second = Number((await rpc(pg, "public.create_wallet('สำรอง')")).wallet.id);
      await as(pg, userB);
      assert.equal((await rpc(pg, 'public.set_wallet_archived($1,true)', [seedB])).status, 'ARCHIVED');
      await as(pg, userB);
      assert.equal((await rpc(pg, 'public.set_wallet_archived($1,true)', [second])).status, 'LAST_ACTIVE_WALLET');
      await as(pg, userB);
      assert.equal((await rpc(pg, 'public.delete_wallet($1)', [second])).status, 'LAST_ACTIVE_WALLET');
      // Deleting an archived, unused wallet is allowed while another stays active.
      await as(pg, userB);
      assert.equal((await rpc(pg, 'public.delete_wallet($1)', [seedB])).status, 'DELETED');
    });

    await test('logo migration only adds a column, its check and one RPC; rerun is a no-op', async () => {
      const before = await snapshot(pg);
      await admin(pg, 'SELECT 1');
      await pg.exec(logoMigration);
      const after = await snapshot(pg);
      const isLogo = f => /^set_wallet_logo\(/.test(f.signature);
      assert.equal(after.functions.filter(isLogo).length, 1);
      assert.deepEqual({ ...after, functions: after.functions.filter(f => !isLogo(f)) }, before);
      await pg.exec(logoMigration);
      assert.deepEqual(await snapshot(pg), after);
      const [x] = await admin(pg, `SELECT has_function_privilege('anon',p.oid,'EXECUTE') a, has_function_privilege('authenticated',p.oid,'EXECUTE') b FROM pg_proc p WHERE proname='set_wallet_logo'`);
      assert.deepEqual(x, { a: false, b: true });
    });

    await test('an owner can set, keep through edits, and clear a logo; money and history never change', async () => {
      const png = 'data:image/png;base64,iVBORw0KGgo=', logo = async () => (await admin(pg, 'SELECT logo FROM wallets WHERE id=$1', [created]))[0].logo;
      const row = await wallet(pg, created), ledgerBefore = await ledger(pg);
      await as(pg, userA);
      const result = await rpc(pg, 'public.set_wallet_logo($1,$2)', [created, png]);
      assert.equal(result.success, true); assert.equal(result.wallet.logo, png);
      assert.deepEqual(await wallet(pg, created), row); assert.deepEqual(await ledger(pg), ledgerBefore);
      await as(pg, userA);
      const edited = await rpc(pg, 'public.update_wallet_details($1,$2,$3,$4,$5)', [created, row.name, row.type, row.color, row.notes]);
      assert.equal(edited.wallet.logo, png);
      await as(pg, userA);
      await rpc(pg, 'public.set_wallet_logo($1,NULL)', [created]);
      assert.equal(await logo(), null); assert.deepEqual(await wallet(pg, created), row);
    });

    await test('logos are refused for another owner, an unapproved user, a script-capable or oversized picture', async () => {
      const png = 'data:image/png;base64,iVBORw0KGgo=', all = () => admin(pg, 'SELECT id, logo FROM wallets ORDER BY id'), before = await all();
      await as(pg, userB); await assert.rejects(rpc(pg, 'public.set_wallet_logo($1,$2)', [created, png]), /WALLET_NOT_FOUND/);
      await as(pg, pending); await assert.rejects(rpc(pg, 'public.set_wallet_logo($1,$2)', [created, png]), /ACCESS_NOT_APPROVED/);
      await as(pg, null, 'anon'); await assert.rejects(rpc(pg, 'public.set_wallet_logo($1,$2)', [created, png]), /permission denied/);
      for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://example.com/a.png', 'data:image/png;base64,AA"><script>', 'data:image/png;base64,' + 'A'.repeat(40000)]) {
        await as(pg, userA); await assert.rejects(rpc(pg, 'public.set_wallet_logo($1,$2)', [created, bad]), /INVALID_WALLET_LOGO/);
        await assert.rejects(admin(pg, 'UPDATE wallets SET logo=$2 WHERE id=$1', [created, bad]), /wallets_logo_small_image/);
      }
      assert.deepEqual(await all(), before);
    });

    await test('wallet count is capped per user', async () => {
      await admin(pg, "INSERT INTO wallets(user_id,name) SELECT $1,'bulk '||g FROM generate_series(1,49) g", [userB]);
      const before = await wallets(pg);
      await as(pg, userB);
      const result = await rpc(pg, "public.create_wallet('เกินโควตา')");
      assert.equal(result.success, false); assert.equal(result.status, 'WALLET_LIMIT_REACHED');
      assert.deepEqual(await wallets(pg), before);
    });

    console.log('\nwallet management: ' + passed + ' passed');
  } finally {
    await pg.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
