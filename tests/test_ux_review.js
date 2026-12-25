'use strict';
// Regression tests for the 2026-12-25 UX review. They run the real inline script
// from index.html against a small fake DOM and a fake database (no network).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const script = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).find(s => s.includes('currentSessionGeneration'));

function harness(rpc) {
  const els = {}, calls = [], alerts = [], pushes = [];
  let hash = '';
  const element = id => {
    if (els[id]) return els[id];
    const classes = new Set(), attrs = {};
    return els[id] = {
      id, value: '', textContent: '', innerHTML: '', style: { setProperty() {} }, dataset: {}, options: [], hidden: false,
      classList: { add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c),
        toggle: (c, on) => { (on === undefined ? !classes.has(c) : on) ? classes.add(c) : classes.delete(c); } },
      setAttribute: (k, v) => { attrs[k] = String(v); }, getAttribute: k => attrs[k] ?? null, removeAttribute: k => { delete attrs[k]; },
      querySelectorAll: () => [], querySelector: () => null, focus() {}, reset() {}
    };
  };
  const store = {};
  const c = vm.createContext({
    document: { getElementById: element, addEventListener() {}, body: element('body'), documentElement: element('html'), activeElement: null,
      querySelector: () => null,
      querySelectorAll: sel => sel === '.drawer-backdrop' ? Object.values(els).filter(e => /Drawer$|Modal$/.test(e.id)) : [] },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    location: { get hash() { return hash; }, set hash(v) { pushes.push(v); hash = v; } },
    addEventListener() {}, scrollTo() {}, alert: m => alerts.push(m), confirm: () => true, prompt: () => null,
    setTimeout: () => 0, clearTimeout() {}, console: { log() {}, warn() {}, error() {} },
    supabase: { createClient: () => ({
      rpc: async (name, args) => { calls.push([name, JSON.parse(JSON.stringify(args || {}))]); return rpc ? rpc(name, args) : { data: { success: true } }; },
      from: () => ({ insert: () => ({ select: async () => ({ error: { message: 'offline' } }) }) })
    }) }
  });
  c.window = c;
  for (const f of ['js/financial-core.js', 'js/access-control.js', 'js/wallet-manager.js']) vm.runInContext(read(f), c);
  vm.runInContext(script, c);
  c.FinancialCore = c.FinancialCore || c.self?.FinancialCore;
  c.currentUser = { id: 'u1' };
  c.appAccessState = { user_id: 'u1', status: 'approved', allowed: true, is_admin: false };
  Object.assign(c.appData, { checklist_items: [], wallets: [{ id: 1, name: 'บัญชี A', type: 'bank', balance: 6000 }, { id: 2, name: 'เงินสด B', type: 'cash', balance: 500 }] });
  return { c, el: element, calls, alerts, pushes, setHash: v => { hash = v; }, fill: o => Object.entries(o).forEach(([k, v]) => { element(k).value = v; }),
    writes: () => calls.filter(([n]) => n.startsWith('execute_')) };
}
const NAME = 'ถ่ายคอนเสิร์ต';
const pad = n => String(n).padStart(2, '0');
const now = new Date(), today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const income = extra => Object.assign({ id: 11, type: 'รายรับ', category: 'ค่าจ้าง', amount: 6000, date: today, details: '[สตูดิโอ | บัญชี A] มัดจำ', related_job: NAME, job_id: 1, wallet_id: 1 }, extra);
function twoJobs(tx, rpc) {
  const h = harness(rpc);
  h.c.appData.jobs = [{ id: 1, title: NAME, job_type: 'วันถ่ายงาน', date: today, budget: 10000 }, { id: 2, title: NAME, job_type: 'วันถ่ายงาน', date: '2099-01-18', budget: 10000 }];
  h.c.appData.transactions = tx;
  h.received = () => h.c.appData.jobs.map(j => h.c.getJobFinancials(j).received);
  return h;
}
const event = { preventDefault() {} };
let n = 0;
async function test(name, fn) { await fn(); n++; console.log('PASS: ' + name); }

(async () => {
  await test('a deposit with job_id counts once across jobs, projects, receivables, dashboard, calendar and Excel', () => {
    for (const id of [1, '1']) {
      const h = twoJobs([income({ job_id: id })]);
      assert.deepEqual(h.received(), [6000, 0]);
      assert.deepEqual(h.c.appData.jobs.map(j => h.c.getJobFinancials(j).unpaid), [4000, 10000]);
      h.c.renderProjectsHub();
      assert.match(h.el('projectsHubList').innerHTML, /฿6,000/); assert.match(h.el('projectsHubList').innerHTML, /฿14,000/);
      h.c.openReceivablesModal(); assert.match(h.el('receivablesTotalAmount').textContent, /14,000/);
      h.c.renderDashboard(); assert.match(h.el('dashKpiUnpaid').textContent, /14,000/);
      h.c.renderCalendar(); assert.match(h.el('monthAgendaJobList').innerHTML, /รับแล้ว ฿6,000 • ค้างรับ ฿4,000/);
      const sheets = {};
      h.c.XLSX = { utils: { book_new: () => ({}), json_to_sheet: r => r, book_append_sheet: (_, r, name) => { sheets[name] = r; } }, writeFile() {} };
      h.c.generateAndDownloadExcel();
      assert.deepEqual(Array.from(sheets.Jobs, r => [r['รับแล้ว (บาท)'], r['ค้างรับ (บาท)']]), [[6000, 4000], [0, 10000]]);
    }
  });

  await test('an unknown job_id never falls back to the name', () => {
    const h = twoJobs([income({ job_id: 99 })]);
    h.c.appData.jobs.pop();
    assert.deepEqual(h.received(), [0]);
    assert.equal(h.c.resolveTxJob(h.c.appData.transactions[0]).status, 'missing');
  });

  await test('legacy links work by ID or by a unique name, and an ambiguous name is flagged, not guessed', () => {
    assert.deepEqual(twoJobs([income({ job_id: null, related_job: '2' })]).received(), [0, 6000]);
    const unique = twoJobs([income({ job_id: null })]); unique.c.appData.jobs[1].title = 'งานอื่น';
    assert.deepEqual(unique.received(), [6000, 0]);
    const h = twoJobs([income({ job_id: null })]);
    assert.deepEqual(h.received(), [0, 0]);
    h.c.openReceivablesModal();
    assert.match(h.el('receivablesList').innerHTML, /ยังไม่นับเข้าคิวใด/); assert.match(h.el('receivablesList').innerHTML, /6,000/);
    h.c.renderTransactions();
    assert.match(h.el('transactionsList').innerHTML, /ตรวจการผูกงาน/); assert.match(h.el('txSummaryIncome').textContent, /6,000/);
    h.c.openIncomeBreakdownModal(); assert.match(h.el('incomeBreakdownTotal').textContent, /6,000/);
  });

  await test('paid_amount stays a fallback without double counting; non-income is ignored', () => {
    const h = twoJobs([income(), income({ id: 12, category: 'ปรับยอดเงิน', amount: 999 }), income({ id: 13, type: 'รายจ่าย', amount: 500 })]);
    h.c.appData.jobs[0].paid_amount = 5000; assert.deepEqual(h.received(), [6000, 0]);
    h.c.appData.jobs[0].paid_amount = 7000; assert.deepEqual(h.received(), [7000, 0]);
  });

  // Typed-in receipts: a deposit first, the rest later, or everything at once.
  const paidHarness = (tx, error) => {
    const h = twoJobs(tx), patches = [];
    h.c.db = { from: table => ({ update: patch => ({ eq: async (col, id) => { patches.push([table, JSON.parse(JSON.stringify(patch)), col, String(id)]); return { error: error || null }; } }) }) };
    h.c.loadAllData = async () => {};
    h.toasts = []; h.c.showToast = m => h.toasts.push(m);
    h.patches = patches;
    h.type = async value => { h.fill({ jobPaidInput: value }); await h.c.handleSaveJobPaid({ preventDefault() {}, target: { dataset: { id: '1' } } }); };
    return h;
  };

  await test('a typed deposit counts as received, leaves the rest outstanding, and touches no wallet or entry', async () => {
    const h = paidHarness([]);
    h.c.openJobDetail(1);
    const sheet = h.el('detailBody').innerHTML;
    assert.match(sheet, /id="jobPaidInput"/); assert.match(sheet, /รับเงินครบแล้ว ฿10,000/);
    await h.type('3000');
    assert.deepEqual(h.patches, [['jobs', { paid_amount: 3000 }, 'id', '1']]);
    assert.deepEqual(h.received(), [3000, 0]); assert.match(h.toasts[0], /ยังค้างรับ ฿7,000/);
    assert.match(h.el('detailBody').innerHTML, /value="3000"/);
    assert.deepEqual(h.writes(), []); assert.deepEqual(h.c.appData.wallets.map(w => w.balance), [6000, 500]);
  });

  await test('the paid-in-full button closes only that job, and the amount can be put back', async () => {
    const h = paidHarness([]);
    await h.c.markJobPaidInFull('1');
    assert.deepEqual(h.patches[0][1], { paid_amount: 10000 }); assert.match(h.toasts[0], /รับเงินครบ/);
    h.c.openReceivablesModal(); assert.equal(h.el('receivablesTotalCount').textContent, '1 งาน');
    h.c.openJobDetail(1); assert.doesNotMatch(h.el('detailBody').innerHTML, /รับเงินครบแล้ว/);
    await h.type(''); assert.deepEqual(h.received(), [0, 0]);
  });

  await test('a received amount below the recorded income, below zero, or not saved is refused and said so', async () => {
    const h = paidHarness([income()]);
    for (const bad of ['5000', '-1']) await h.type(bad);
    assert.equal(h.patches.length, 0); assert.equal(h.alerts.length, 2); assert.match(h.alerts[0], /6,000/);
    await h.type('6000'); assert.equal(h.patches.length, 0); // same amount: nothing to save
    const off = paidHarness([], { message: 'offline' });
    await off.type('3000');
    assert.deepEqual(off.received(), [0, 0]); assert.match(off.alerts[0], /ไม่สำเร็จ/); assert.deepEqual(off.toasts, []);
  });

  await test('editing a job sends the received amount only when it was changed', async () => {
    const h = paidHarness([income()]);
    h.c.openEditJob(1); assert.equal(String(h.el('jobPaid').value), '6000');
    h.el('jobPaid').value = h.el('jobPaid').dataset.initial = '6000'; // a real input holds text
    await h.c.handleSaveJob(event); assert.ok(!('paid_amount' in h.patches[0][1]));
    h.c.openEditJob(1); h.el('jobPaid').value = '8000';
    await h.c.handleSaveJob(event); assert.equal(h.patches[1][1].paid_amount, 8000);
    h.c.openAddJobModal(); assert.equal(h.el('jobPaid').value, '');
  });

  await test('300 jobs x 1,200 linked receipts: totals are right, no nested job search, no stale cache', () => {
    const h = harness();
    const jobs = Array.from({ length: 300 }, (_, i) => ({ id: i + 1, title: 'งาน ' + (i % 100), budget: 1000 }));
    let searches = 0;
    for (const k of ['find', 'filter']) Object.defineProperty(jobs, k, { value(...a) { searches++; return Array.prototype[k].apply(this, a); } });
    h.c.appData.jobs = jobs;
    h.c.appData.transactions = Array.from({ length: 1200 }, (_, i) => income({ id: i, amount: 10, related_job: 'งาน 0', job_id: i % 2 ? (i % 300) + 1 : String((i % 300) + 1) }));
    assert(jobs.every(j => h.c.getJobFinancials(j).received === 40));
    assert.equal(searches, 0);
    h.c.appData.transactions[0].job_id = 2;
    assert.deepEqual([h.c.getJobFinancials(jobs[0]).received, h.c.getJobFinancials(jobs[1]).received], [30, 50]);
  });

  await test('editing an ambiguous link shows dated choices, picks none, and keeps the old values until one is chosen', async () => {
    const h = twoJobs([income({ job_id: null, category: 'หมวดที่ลบแล้ว' })], async (name, a) => ({ data: { success: true, transaction: { id: 11, amount: a.p_amount, category: a.p_category, related_job: a.p_related_job, job_id: a.p_job_id } } }));
    h.c.openEditTx(11);
    assert.equal(h.el('txRelatedJob').value, '__KEEP__'); assert.equal(h.el('txJobLinkHint').hidden, false);
    assert.match(h.el('txRelatedJob').innerHTML, /18 ม\.ค\. 2642 • คิว #2/);
    await h.c.handleSaveTx(event);
    assert.equal(h.writes()[0][1].p_related_job, NAME); assert.equal(h.writes()[0][1].p_job_id, null);
    assert.equal(h.writes()[0][1].p_category, 'หมวดที่ลบแล้ว');
    h.c.openEditTx(11); h.fill({ txRelatedJob: '2' });
    await h.c.handleSaveTx(event);
    assert.equal(h.writes()[1][1].p_job_id, 2);
    assert.deepEqual(h.received(), [0, 6000]);
    assert.match(h.el('projectsHubList').innerHTML, /฿14,000/); // refreshed without realtime
  });

  await test('income comparison uses yesterday, last month and last year, across a year boundary', () => {
    const h = harness(), base = new Date(2027, 0, 1);
    const tx = (date, amount) => ({ type: 'รายรับ', category: 'ค่าจ้าง', date, amount });
    const pct = (p, list) => { const r = h.c.getIncomeComparison(p, base, list); return [r.pct, r.label]; };
    assert.deepEqual(pct('today', [tx('2027-01-01', 6000), tx('2026-12-31', 5000), tx('2026-12-30', 9)]), [20, 'วันก่อน']);
    assert.deepEqual(pct('month', [tx('2027-01-01', 6000), tx('2026-12-05', 5000), tx('2026-01-05', 9)]), [20, 'เดือนก่อน']);
    assert.deepEqual(pct('year', [tx('2027-01-01', 6000), tx('2026-03-05', 5000), tx('2025-12-05', 9)]), [20, 'ปีก่อน']);
    assert.deepEqual(pct('month', []), [null, 'เดือนก่อน']);
    h.c.renderDashboard();
    assert.match(h.el('dashBalanceChange').textContent, /ไม่มีฐานเปรียบเทียบ/);
    assert.doesNotMatch(html, /\+100% จากช่วงก่อน/);
  });

  await test('scope follows between the entry page, the overview and the form, and "all" survives a visit', () => {
    const h = harness();
    h.c.setTxScope('personal'); h.c.switchTab('finance');
    assert.equal(h.c.finScope, 'personal'); assert.equal(h.el('btnFinScopePersonal').getAttribute('aria-selected'), 'true');
    h.c.setFinScope('studio'); assert.equal(h.c.currentScope, 'studio'); assert.equal(h.el('btnFinScopePersonal').getAttribute('aria-selected'), 'false');
    h.c.switchTab('transactions'); h.c.setTxScope('all'); h.c.switchTab('finance');
    assert.equal(h.el('finScopeNote').hidden, false); h.c.setFinScope('studio');
    assert.equal(h.c.currentScope, 'all');
    h.c.setFinScope('personal'); h.c.openAddTxModal();
    assert.equal(h.el('txScope').value, 'ส่วนตัว'); assert.equal(h.c.currentScope, 'personal');
    h.c.txSelectedYear = 2026; h.c.txSelectedMonth = 0; h.c.changeFinMonth(-1);
    assert.match(h.el('finHeroLabel').textContent, /รับสุทธิ ธันวาคม 2568/);
  });

  await test('saving 1,250 on top of 6,000 updates the open overview to 7,250 at once', async () => {
    const h = twoJobs([income()], async (name, a) => ({ data: { success: true, transaction: { id: 50, date: a.p_date, type: a.p_type, category: a.p_category, amount: a.p_amount, details: a.p_details } } }));
    h.c.switchTab('finance'); assert.equal(h.el('finHeroNet').textContent, '฿6,000.00');
    h.c.openAddTxModalWithType('รายรับ'); h.fill({ txAmount: '1250' });
    assert.equal(h.el('txCategory').value, 'ทั่วไป');
    await h.c.handleSaveTx(event);
    assert.equal(h.el('finHeroNet').textContent, '฿7,250.00');
    await h.c.deleteTx(50); assert.equal(h.el('finHeroNet').textContent, '฿6,000.00');
  });

  await test('no made-up time and no placeholder category can be saved', async () => {
    assert.doesNotMatch(html, /txTime/);
    const h = harness(); h.c.openAddTxModal(); h.fill({ txAmount: '10', txCategory: '__ADD_NEW__' });
    await h.c.handleSaveTx(event); assert.equal(h.writes().length, 0); assert.equal(h.alerts.length, 1);
    h.c.handleTxCategoryChange('__ADD_NEW__'); assert.equal(h.el('txCategory').value, 'ทั่วไป');
  });

  await test('Back and unknown hashes land on the dashboard without extra history or touching auth callbacks', () => {
    const h = harness();
    h.c.switchTab('dashboard'); assert.deepEqual(h.pushes, []);
    h.c.switchTab('transactions'); assert.deepEqual(h.pushes, ['#transactions']);
    h.setHash(''); h.c.handleHashChange(); assert.equal(h.c.currentTab, 'dashboard'); assert(h.el('tab-dashboard').classList.contains('active'));
    for (const bad of ['#nope', '#constructor', '#access_token=x&type=recovery']) {
      h.c.switchTab('bills', false); h.setHash(bad); h.c.handleHashChange();
      assert.equal(h.c.currentTab, 'dashboard'); assert.equal(h.c.location.hash, bad);
    }
    assert.equal(h.pushes.length, 1);
  });

  await test('search understands formatted amounts and separates an empty month from no matches', () => {
    const h = twoJobs([income()]), list = () => h.el('transactionsList').innerHTML;
    for (const q of ['6000', '6,000', '6,000.00', '฿6,000', 'มัดจำ', NAME, 'ค่าจ้าง']) { h.fill({ txSearchInput: q }); h.c.renderTransactions(); assert.match(list(), /tx-row/, q); }
    assert.equal(h.c.matchesTxAmount(1250.5, '1,250.50'), true); assert.equal(h.c.matchesTxAmount(6000, 'abc'), false);
    h.fill({ txSearchInput: 'zzz' }); h.c.renderTransactions();
    assert.match(list(), /ไม่พบรายการตามตัวกรอง/); assert.equal(h.el('txSummaryNote').hidden, false);
    const before = [h.c.currentScope, h.c.txSelectedMonth]; h.c.clearTxFilters();
    assert.match(list(), /tx-row/); assert.deepEqual([h.c.currentScope, h.c.txSelectedMonth], before); assert.equal(h.el('txSummaryNote').hidden, true);
    h.c.appData.transactions = []; h.c.renderTransactions(); assert.match(list(), /ยังไม่มีรายการใน/); assert.doesNotMatch(list(), /clearTxFilters/);
  });

  await test('transfer opens the two-wallet form with the typed values and only execute_wallet_transfer is called', async () => {
    const h = harness(); h.c.loadAllData = async () => {};
    h.c.openAddTxModal(); h.fill({ txAmount: '350', txDate: '2026-12-20', txDetails: 'ออม', txAccount: 'เงินสด B' });
    h.c.setTxFormType('โอนย้าย');
    assert.equal(h.writes().length, 0); assert(h.el('transferModal').classList.contains('active'));
    assert.deepEqual(['transferFromWallet', 'transferAmountInput', 'transferDateInput', 'transferNoteInput'].map(i => String(h.el(i).value)), ['2', '350', '2026-12-20', 'ออม']);
    h.fill({ transferToWallet: '1' }); await h.c.handleInternalTransfer(event);
    assert.deepEqual(h.writes(), [['execute_wallet_transfer', { p_from_id: 2, p_to_id: 1, p_amount: 350, p_fee: 0, p_date: '2026-12-20', p_note: 'ออม' }]]);
  });

  await test('transfers are refused with one wallet, while editing, and by create/update', async () => {
    const h = harness(); h.c.appData.transactions = [income(), income({ id: 12, type: 'โอนย้าย' })];
    for (const editId of ['', '11']) {
      h.fill({ txEditId: editId, txAmount: '350', txType: 'โอนย้าย', txCategory: 'x', txDate: today });
      await h.c.handleSaveTx(event);
    }
    h.c.openEditTx(11); assert.equal(h.el('btnTypeTransfer').hidden, true);
    h.c.setTxFormType('โอนย้าย'); assert.equal(h.el('txType').value, 'รายรับ');
    h.c.openEditTx(12); assert.equal(h.el('txEditId').value, 11);
    h.c.openAddTxModal(); h.c.appData.wallets.pop(); h.c.setTxFormType('โอนย้าย');
    assert.match(h.alerts.at(-1), /อย่างน้อย 2 ใบ/); assert(!h.el('transferModal').classList.contains('active'));
    assert.equal(h.writes().length, 0);
  });

  await test('PDF prints only what the user typed, escaped, and keeps the form when blocked', () => {
    const h = harness(); let out = '', opened = 0;
    const popup = { document: { open() {}, close() {}, write(x) { out = x; } } };
    const base = { pdfJobTitle: '<b>งาน</b>', pdfClientName: 'ลูกค้า', pdfAmount: '500', pdfDocType: 'invoice' };
    h.c.open = () => { opened++; return null; };
    h.c.openPDFModal(); h.fill({ ...base, pdfAmount: '0' }); h.c.handleGeneratePDF(event); assert.equal(opened, 0);
    h.fill(base); h.c.handleGeneratePDF(event);
    assert(h.el('pdfDrawer').classList.contains('active')); assert.equal(h.el('pdfClientName').value, 'ลูกค้า');
    h.c.open = () => popup; h.c.handleGeneratePDF(event);
    const page = out.slice(out.indexOf('<div class="page">'));
    assert.doesNotMatch(page, /contact@|08x|บัญชี A|ไทยพาณิชย์|SHARPEN|บริการถ่ายภาพ|payment-box|<b>งาน/i);
    assert(page.includes('INV-' + today.replace(/-/g, ''))); assert(page.includes(today));
    h.fill({ pdfIssuer: 'สตูดิโอ <ก>', pdfContact: 'โทร 1', pdfPayment: 'ธนาคาร <x>' }); h.c.handleGeneratePDF(event);
    assert.match(out, /สตูดิโอ &lt;ก&gt;/); assert.match(out, /โทร 1/); assert.match(out, /ธนาคาร &lt;x&gt;/);
  });

  await test('calendar add buttons use and name the selected day; other pages use today', () => {
    const h = harness(); h.c.switchTab('calendar'); h.c.calSelectedDate = new Date(2027, 0, 18); h.c.renderCalendar();
    for (const open of ['openContextAction', 'openAddJobFromCalendar']) { h.el('jobDate').value = ''; h.c[open](); assert.equal(h.el('jobDate').value, '2027-01-18'); }
    for (const id of ['calAddBtnText', 'desktopActionBtnText']) assert.equal(h.el(id).textContent, 'เพิ่มงาน 18 ม.ค. 2570');
    h.c.setCalViewMode('timeline'); assert.equal(h.el('btnCalNext').getAttribute('aria-label'), 'ถัดไป 7 วัน');
    // The + in the bottom bar now opens Quick Create on every page, so its name no longer follows the selected day.
    assert.match(html, /id="navAddBtn"[^>]*aria-label="เพิ่มรายการ"/); assert.match(html, /id="navAddBtn"[^>]*onclick="openQuickCreate\(\)"/);
    h.c.switchTab('dashboard');
    h.c.openAddJobModal(); assert.equal(h.el('jobDate').value, today);
  });

  console.log(`UX review: ${n} tests passed`);
})().catch(err => { console.error(err); process.exitCode = 1; });
