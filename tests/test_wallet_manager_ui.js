'use strict';
// Frontend regression tests for js/wallet-manager.js: every wallet write goes
// through an RPC, local state changes only after the server confirms, and a
// failed save keeps the form open.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'js/wallet-manager.js'), 'utf8');
const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const serverRow = extra => Object.assign({ id: 7, name: 'เงินสด', type: 'cash', color: '#AABBCC',
  icon: 'fa-money-bill-wave', balance: 500, opening_balance: 500, is_archived: false, notes: null }, extra);

function harness(rpc) {
  const elements = {}, calls = [], alerts = [], confirms = [], toasts = [];
  let closed = 0, refreshed = 0, tableWrites = 0;
  const element = id => elements[id] || (elements[id] = { value: '', disabled: false, readOnly: false, style: {},
    textContent: '', innerHTML: '', classList: { add() {}, remove() {} } });
  const c = vm.createContext({
    appData: { wallets: [serverRow({ id: 1, name: 'กสิกร', type: 'bank', balance: 1300, opening_balance: 1000 })], archivedWallets: [] },
    currentUser: { id: 'a' }, currentSessionGeneration: 1, isBalanceHidden: false,
    document: { getElementById: element },
    db: {
      rpc: async (name, args) => { calls.push([name, args]); return rpc(name, args, c); },
      from() { tableWrites++; throw new Error('direct table access is not allowed'); }
    },
    isMutationSessionValid: (token, user) => token === c.currentSessionGeneration && c.currentUser && c.currentUser.id === user,
    alert: m => alerts.push(m),
    confirm: m => { confirms.push(m); return c.confirmAnswer; },
    confirmAnswer: true,
    showToast: m => toasts.push(m), closeAllDrawers() { closed++; },
    saveWalletsToLocal() {}, renderDashboard() { refreshed++; }, populateAllWalletSelects() {},
    openWalletReconModal() {}, getTodayDateStr: () => '2026-11-19',
    escapeHtml: s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])),
    Number, Math, String, parseFloat, parseInt, console
  });
  vm.runInContext(source, c);
  const fill = values => Object.entries(values).forEach(([id, value]) => { element(id).value = value; });
  return { c, element, fill, calls, alerts, confirms, toasts,
    get closed() { return closed; }, get refreshed() { return refreshed; }, get tableWrites() { return tableWrites; } };
}
const submit = h => h.c.handleSaveWallet({ preventDefault() {} });
const addForm = { walletEditId: '', walletNameInput: '  เงินสด ', walletTypeInput: 'cash', walletActualBalanceInput: '500',
  walletOpeningInput: '0.00', walletColorInput: '#AABBCC', walletNotesInput: '' };
const editForm = { walletEditId: '1', walletNameInput: 'กสิกร หลัก', walletTypeInput: 'bank', walletActualBalanceInput: '99999',
  walletOpeningInput: '1000.00', walletColorInput: '#168EA1', walletNotesInput: 'โน้ต' };

let n = 0;
async function test(name, fn) { await fn(); console.log('PASS: ' + name); n++; }

(async () => {
  await test('page source has no direct wallet writes or raw balance RPC, and loads the wallet manager', async () => {
    assert.doesNotMatch(index, /from\(\s*['"]wallets['"]\s*\)\s*\.\s*(insert|update|upsert|delete)/);
    assert.doesNotMatch(index, /from\(\s*['"](transactions|transfers)['"]\s*\)\s*\.\s*(insert|update|upsert|delete)/);
    assert.doesNotMatch(index, /adjust_wallet_balance|syncWalletBalanceToBackend|adjustWalletBalanceOnBackend/);
    assert.doesNotMatch(source, /\.from\(/);
    assert.doesNotMatch(source, /adjust_wallet_balance/);
    assert.match(index, /<script src="js\/wallet-manager\.js"><\/script>/);
    for (const fn of ['handleSaveWallet', 'deleteWallet', 'openEditWallet', 'openAddWalletModal', 'onDeleteCurrentWallet']) {
      assert.doesNotMatch(index, new RegExp('function\\s+' + fn + '\\s*\\('), fn + ' must live only in wallet-manager.js');
      assert.match(source, new RegExp('function\\s+' + fn + '\\s*\\('));
    }
    for (const id of ['walletActualLabelText', 'walletActualHint', 'walletReconLink', 'walletOpeningGroup', 'btnArchiveWallet', 'dashArchivedWallets']) {
      assert(index.includes('id="' + id + '"'), id);
    }
  });

  await test('creating a wallet calls create_wallet and uses the server row, never a client-made id', async () => {
    const h = harness(async () => ({ data: { success: true, status: 'CREATED', wallet: serverRow() } }));
    h.fill(addForm);
    await submit(h);
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [['create_wallet', { p_name: 'เงินสด', p_type: 'cash', p_opening_balance: 500,
      p_opening_date: '2026-11-19', p_color: '#AABBCC', p_notes: null }]]);
    assert.deepEqual(h.c.appData.wallets.map(w => w.id), [1, 7]);
    assert.equal(h.c.appData.wallets[1].balance, 500);
    assert.equal(h.closed, 1); assert.equal(h.alerts.length, 0); assert.equal(h.tableWrites, 0);
    assert.equal(h.element('btnSubmitWallet').disabled, false);
  });

  await test('a failed save keeps the form open, changes no local state and says it failed', async () => {
    const results = [
      { error: { message: 'Failed to fetch' } },
      { error: { message: 'INVALID_WALLET_NAME: name must be 1-80 characters', code: '22023' } },
      { data: { success: false, status: 'WALLET_LIMIT_REACHED', message: 'มีกระเป๋าเงินครบจำนวนสูงสุดแล้ว (50 ใบ)' } },
      { data: null }, { data: { success: true, status: 'CREATED' } }
    ];
    for (const result of results) {
      const h = harness(async () => result);
      h.fill(addForm);
      await submit(h);
      assert.equal(h.closed, 0); assert.equal(h.toasts.length, 0); assert.equal(h.refreshed, 0);
      assert.equal(h.alerts.length, 1); assert.match(h.alerts[0], /ไม่สำเร็จ/);
      assert.deepEqual(h.c.appData.wallets.map(w => w.id), [1]);
      assert.equal(h.element('walletNameInput').value, addForm.walletNameInput);
      assert.equal(h.element('btnSubmitWallet').disabled, false);
    }
    const thrown = harness(async () => { throw new Error('network down'); });
    thrown.fill(addForm);
    await submit(thrown);
    assert.equal(thrown.closed, 0); assert.equal(thrown.alerts.length, 1);
    assert.equal(thrown.element('btnSubmitWallet').disabled, false);
    // The limit message comes from the server verbatim.
    const limit = harness(async () => results[2]); limit.fill(addForm); await submit(limit);
    assert.match(limit.alerts[0], /50 ใบ/);
  });

  await test('invalid amounts are rejected before any request', async () => {
    const h = harness(async () => ({ data: { success: true, wallet: serverRow() } }));
    h.fill(Object.assign({}, addForm, { walletActualBalanceInput: '' }));
    await submit(h);
    h.fill(Object.assign({}, editForm, { walletOpeningInput: 'abc' }));
    await submit(h);
    assert.equal(h.calls.length, 0); assert.equal(h.alerts.length, 2);
  });

  await test('editing never sends a balance; the opening balance is sent only when the user changed it', async () => {
    const reply = async (name, args) => ({ data: { success: true, status: 'UPDATED',
      wallet: serverRow({ id: 1, name: args.p_name, type: 'bank', balance: 1300, opening_balance: 1000, notes: args.p_notes }) } });
    const h = harness(reply);
    h.fill(editForm); // the (read-only) balance box holds 99999; it must be ignored
    await submit(h);
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [['update_wallet_details', { p_wallet_id: 1, p_name: 'กสิกร หลัก', p_type: 'bank',
      p_color: '#168EA1', p_notes: 'โน้ต' }]]);
    assert.equal(h.c.appData.wallets[0].name, 'กสิกร หลัก');
    assert.equal(h.c.appData.wallets[0].balance, 1300);

    const changed = harness(reply);
    changed.fill(Object.assign({}, editForm, { walletOpeningInput: '1200' }));
    await submit(changed);
    assert.equal(changed.calls[0][1].p_opening_balance, 1200);
    assert(!('p_balance' in changed.calls[0][1]));

    const refused = harness(async () => ({ data: { success: false, status: 'WALLET_HAS_HISTORY', message: 'กระเป๋านี้มีรายการแล้ว' } }));
    refused.fill(Object.assign({}, editForm, { walletOpeningInput: '1200' }));
    await submit(refused);
    assert.match(refused.alerts[0], /มีรายการแล้ว/); assert.equal(refused.closed, 0);
    assert.equal(refused.c.appData.wallets[0].opening_balance, 1000);
    assert.equal(refused.c.appData.wallets[0].name, 'กสิกร');
  });

  await test('edit mode makes the balance read-only and points to reconciliation; add mode hides the opening field', async () => {
    const h = harness(async () => ({}));
    h.c.openEditWallet(1);
    assert.equal(h.element('walletActualBalanceInput').readOnly, true);
    assert.equal(h.element('walletActualBalanceInput').value, '1300.00');
    assert.equal(h.element('walletReconLink').style.display, 'inline-flex');
    assert.equal(h.element('walletOpeningGroup').style.display, 'block');
    assert.equal(h.element('btnArchiveWallet').style.display, 'flex');
    h.c.openAddWalletModal();
    assert.equal(h.element('walletActualBalanceInput').readOnly, false);
    assert.equal(h.element('walletReconLink').style.display, 'none');
    assert.equal(h.element('walletOpeningGroup').style.display, 'none');
    assert.equal(h.element('btnDeleteWallet').style.display, 'none');
    assert.equal(h.element('btnArchiveWallet').style.display, 'none');
  });

  await test('a double submit sends one request', async () => {
    let release;
    const h = harness(() => new Promise(r => { release = r; }));
    h.fill(addForm);
    const first = submit(h), second = submit(h);
    release({ data: { success: true, status: 'CREATED', wallet: serverRow() } });
    await Promise.all([first, second]);
    assert.equal(h.calls.length, 1);
    assert.equal(h.c.appData.wallets.length, 2);
  });

  await test('a response that arrives after the session changed is discarded', async () => {
    let release;
    const h = harness(() => new Promise(r => { release = r; }));
    h.fill(addForm);
    const waiting = submit(h);
    h.c.currentUser = { id: 'b' }; h.c.currentSessionGeneration++; h.c.appData = { wallets: [], archivedWallets: [] };
    release({ data: { success: true, status: 'CREATED', wallet: serverRow() } });
    await waiting;
    assert.deepEqual(h.c.appData.wallets, []); assert.equal(h.closed, 0); assert.equal(h.toasts.length, 0);
  });

  await test('deleting removes the wallet only after the server confirms', async () => {
    const h = harness(async () => ({ data: { success: true, status: 'DELETED', wallet_id: 1 } }));
    await h.c.deleteWallet(1);
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls)), [['delete_wallet', { p_wallet_id: 1 }]]);
    assert.equal(h.c.appData.wallets.length, 0);

    const failed = harness(async () => ({ error: { message: 'Failed to fetch' } }));
    await failed.c.deleteWallet(1);
    assert.equal(failed.c.appData.wallets.length, 1); assert.match(failed.alerts[0], /ลบกระเป๋าเงินไม่สำเร็จ/);

    const last = harness(async () => ({ data: { success: false, status: 'LAST_ACTIVE_WALLET', message: 'ต้องมีกระเป๋าเงินที่ใช้งานอยู่อย่างน้อย 1 ใบ' } }));
    await last.c.deleteWallet(1);
    assert.equal(last.c.appData.wallets.length, 1); assert.match(last.alerts[0], /อย่างน้อย 1 ใบ/);
    assert.equal(last.calls.length, 1); // no archive offer for this refusal

    const declined = harness(async () => ({}));
    declined.c.confirmAnswer = false;
    await declined.c.deleteWallet(1);
    assert.equal(declined.calls.length, 0);
  });

  await test('a wallet with history is offered hiding instead, and moves to the hidden list once confirmed', async () => {
    const h = harness(async name => name === 'delete_wallet'
      ? { data: { success: false, status: 'WALLET_HAS_HISTORY', message: 'กระเป๋านี้มีประวัติรายการ จึงลบไม่ได้' } }
      : { data: { success: true, status: 'ARCHIVED', wallet: serverRow({ id: 1, name: 'กสิกร', balance: 1300, is_archived: true }) } });
    await h.c.deleteWallet(1);
    assert.deepEqual(h.calls.map(call => call[0]), ['delete_wallet', 'set_wallet_archived']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls[1][1])), { p_wallet_id: 1, p_archived: true });
    assert.equal(h.confirms.length, 2); assert.match(h.confirms[1], /ซ่อนกระเป๋านี้แทน/);
    assert.equal(h.c.appData.wallets.length, 0);
    assert.deepEqual(h.c.appData.archivedWallets.map(w => w.id), [1]);

    h.c.renderArchivedWallets();
    assert.match(h.element('dashArchivedWallets').innerHTML, /กระเป๋าที่ซ่อนไว้ \(1\)/);
    assert.match(h.element('dashArchivedWallets').innerHTML, /restoreWallet\(1\)/);
    assert.equal(h.element('dashArchivedWallets').style.display, 'block');
  });

  await test('hiding warns about a non-zero balance; restoring returns the wallet to the active list', async () => {
    const h = harness(async (name, args) => ({ data: { success: true, status: args.p_archived ? 'ARCHIVED' : 'RESTORED',
      wallet: serverRow({ id: 1, name: 'กสิกร', balance: 1300, is_archived: args.p_archived }) } }));
    assert.equal(await h.c.setWalletArchived(1, true, false), true);
    assert.match(h.confirms[0], /1,300\.00/); assert.match(h.confirms[0], /ไม่ถูกนับรวม/);
    assert.equal(h.c.appData.wallets.length, 0);
    assert.equal(await h.c.restoreWallet(1), true);
    assert.deepEqual(h.c.appData.wallets.map(w => w.id), [1]);
    assert.equal(h.c.appData.archivedWallets.length, 0);
    h.c.renderArchivedWallets();
    assert.equal(h.element('dashArchivedWallets').style.display, 'none');

    const refused = harness(async () => ({ data: { success: false, status: 'LAST_ACTIVE_WALLET', message: 'ต้องมีกระเป๋าเงินที่ใช้งานอยู่อย่างน้อย 1 ใบ' } }));
    assert.equal(await refused.c.setWalletArchived(1, true, true), false);
    assert.equal(refused.c.appData.wallets.length, 1); assert.match(refused.alerts[0], /อย่างน้อย 1 ใบ/);
  });

  await test('hidden wallet names are escaped when rendered', async () => {
    const h = harness(async () => ({}));
    h.c.appData.archivedWallets = [serverRow({ id: 9, name: '<img src=x onerror=alert(1)>', is_archived: true })];
    h.c.renderArchivedWallets();
    assert.doesNotMatch(h.element('dashArchivedWallets').innerHTML, /<img/);
  });

  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  await test('a logo is saved through set_wallet_logo after the account, only when it changed, and can be removed', async () => {
    const h = harness(async (name, a) => ({ data: { success: true, status: 'UPDATED', wallet: serverRow({ id: 1, name: 'กสิกร หลัก', type: 'bank', balance: 1300, opening_balance: 1000, logo: name === 'set_wallet_logo' ? a.p_logo : (h0.logo || null) }) } }));
    const h0 = { logo: null };
    h.c.openEditWallet(1); h.fill(editForm); h.c.setWalletLogoField(PNG);
    await submit(h);
    assert.deepEqual(h.calls.map(c => c[0]), ['update_wallet_details', 'set_wallet_logo']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.calls[1][1])), { p_wallet_id: 1, p_logo: PNG });
    assert.equal(h.c.appData.wallets[0].logo, PNG); assert.equal(h.closed, 1); assert.equal(h.tableWrites, 0);
    h0.logo = PNG; h.c.openEditWallet(1); assert.equal(h.element('walletLogoData').value, PNG);
    await submit(h); assert.equal(h.calls.length, 3); // unchanged logo: account details only
    h.c.openEditWallet(1); h.c.setWalletLogoField('');
    await submit(h); assert.equal(h.calls[4][1].p_logo, null); assert.equal(h.c.appData.wallets[0].logo, null);
  });

  await test('when only the logo fails, the new account is kept, said so, and a retry edits it instead of adding another', async () => {
    let fail = true;
    const row = () => serverRow({ logo: null });
    const h = harness(async (name, a) => name === 'set_wallet_logo' && fail ? { error: { message: 'offline' } } : { data: { success: true, status: 'OK', wallet: Object.assign(row(), name === 'set_wallet_logo' ? { logo: a.p_logo } : {}) } });
    h.c.openAddWalletModal(); h.fill(addForm); h.c.setWalletLogoField(PNG);
    await submit(h);
    assert.equal(h.closed, 0); assert.match(h.alerts[0], /บันทึกข้อมูลบัญชีแล้ว แต่บันทึกโลโก้ไม่สำเร็จ/);
    assert.deepEqual(h.c.appData.wallets.map(w => w.id), [1, 7]);
    assert.equal(Number(h.element('walletEditId').value), 7); assert.equal(h.element('walletLogoData').value, PNG); assert.equal(h.element('walletOpeningInput').value, '500.00');
    fail = false; await submit(h);
    assert.deepEqual(h.calls.map(c => c[0]), ['create_wallet', 'set_wallet_logo', 'update_wallet_details', 'set_wallet_logo']);
    assert.ok(!('p_opening_balance' in h.calls[2][1])); assert.deepEqual(h.c.appData.wallets.map(w => w.id), [1, 7]); assert.equal(h.closed, 1);
  });

  await test('only small raster pictures are ever shown, and entries find their account by id before name', async () => {
    const h = harness(async () => ({}));
    for (const bad of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://example.com/a.png', PNG + '");}body{display:none}', 'data:image/png;base64,' + 'A'.repeat(40001), undefined, 5]) {
      const w = serverRow({ logo: bad });
      assert.doesNotMatch(h.c.walletMarkHtml(w), /has-logo/); assert.equal(h.c.walletInlineLogo(w), '');
      h.c.appData.wallets = [w]; h.c.syncWalletLogoStyles(); assert.equal(h.element('walletLogoStyles').textContent, '');
    }
    h.c.appData.wallets = [serverRow({ id: 1, name: 'A', logo: PNG }), serverRow({ id: 2, name: 'B', logo: null })];
    h.c.syncWalletLogoStyles(); assert.equal(h.element('walletLogoStyles').textContent, '.wallet-logo-1{background-image:url("' + PNG + '")}');
    assert.equal(h.c.findTxWallet({ wallet_id: 2 }, 'A').id, 2); assert.equal(h.c.findTxWallet({}, 'A').id, 1); assert.equal(h.c.findTxWallet({}, 'Z'), null);
  });

  await test('signed-out sessions cannot start a wallet write', async () => {
    const h = harness(async () => ({}));
    h.c.currentUser = null; h.fill(addForm);
    await submit(h); await h.c.deleteWallet(1); await h.c.setWalletArchived(1, true, true);
    assert.equal(h.calls.length, 0);
  });

  console.log('\nwallet manager UI: ' + n + ' passed');
})().catch(error => { console.error(error); process.exit(1); });
