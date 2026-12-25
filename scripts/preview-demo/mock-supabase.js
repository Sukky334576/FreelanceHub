// In-memory stand-in for supabase-js, used only by scripts/preview-demo.js.
// Pick a data set with ?scenario=normal|empty|many|large|negative|new
// Add &fail=1 to make every write fail, &slow=1 to slow writes down.
(function() {
  'use strict';
  var query = new URLSearchParams(location.search);
  var scenario = query.get('scenario') || 'normal';
  var failWrites = query.get('fail') === '1';
  var delay = query.get('slow') === '1' ? 1500 : 60;
  var user = { id: 'preview-' + scenario, email: 'preview@example.test', user_metadata: {} };
  var nextId = 9000;

  function day(offset) {
    var d = new Date();
    d.setDate(d.getDate() + offset);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  // Day n of the month that is `back` months ago.
  function monthDay(back, n) {
    var d = new Date();
    d = new Date(d.getFullYear(), d.getMonth() - back, n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function job(id, title, type, offset, extra) {
    return Object.assign({ id: id, title: title, job_type: type, date: day(offset), end_date: null, location: '', budget: 0,
      profit: 0, description: '', remark: '', is_complete: false, status: 'pending' }, extra);
  }
  function tx(id, date, type, category, amount, scope, account, note, extra) {
    return Object.assign({ id: id, date: date, type: type, category: category, amount: amount,
      details: '[' + scope + ' | ' + account + ']' + (note ? ' ' + note : ''), related_job: null, job_id: null, wallet_id: null }, extra);
  }
  var cats = [['ค่าจ้าง', 'รายรับ'], ['มัดจำ', 'รายรับ'], ['เงินเดือน', 'รายรับ'], ['ขายฟุตเทจ', 'รายรับ'],
    ['ค่าอาหาร', 'รายจ่าย'], ['ค่าเดินทาง', 'รายจ่าย'], ['ค่าทีมงาน', 'รายจ่าย'], ['ค่าอุปกรณ์', 'รายจ่าย'], ['ค่าที่พัก', 'รายจ่าย'],
    ['ค่าไฟสตูดิโอ', 'รายจ่าย'], ['ค่าใช้จ่ายทั่วไป', 'รายจ่าย']].map(function(c, i) { return { id: i + 1, name: c[0], type: c[1], color: '#4D7CFF' }; });

  var BANK = 'บัญชีสตูดิโอ', HOME = 'บัญชีส่วนตัว', CASH = 'เงินสดกองถ่าย';
  function wallets(a, b, c) {
    return [
      { id: 1, name: BANK, type: 'bank', color: '#168EA1', balance: a, opening_balance: 0, is_archived: false, notes: 'รับเงินงาน' },
      { id: 2, name: HOME, type: 'bank', color: '#0B9D83', balance: b, opening_balance: 0, is_archived: false, notes: null },
      { id: 3, name: CASH, type: 'cash', color: '#D97706', balance: c, opening_balance: 0, is_archived: false, notes: null }
    ];
  }

  function normalData() {
    var t = [
      tx(101, day(0), 'รายรับ', 'มัดจำ', 6000, 'สตูดิโอ', BANK, 'มัดจำงานคอนเสิร์ต', { job_id: 1, related_job: 'ถ่ายคอนเสิร์ตปลายปี', wallet_id: 1 }),
      tx(102, day(0), 'รายจ่าย', 'ค่าอาหาร', 480, 'สตูดิโอ', CASH, 'ข้าวทีมงานกองเช้า', { job_id: 1, related_job: 'ถ่ายคอนเสิร์ตปลายปี', wallet_id: 3 }),
      tx(103, day(-1), 'รายจ่าย', 'ค่าเดินทาง', 1250, 'สตูดิโอ', BANK, 'ค่าน้ำมันและทางด่วนไปดูสถานที่', { job_id: 3, related_job: 'วิดีโอเปิดตัวรีสอร์ตเขาใหญ่', wallet_id: 1 }),
      tx(104, day(-1), 'รายจ่าย', 'ค่าอาหาร', 219, 'ส่วนตัว', HOME, 'มื้อเย็น', { wallet_id: 2 }),
      tx(105, day(-3), 'รายรับ', 'ค่าจ้าง', 24000, 'สตูดิโอ', BANK, 'งวดสุดท้าย วิดีโอสัมภาษณ์ผู้บริหาร', { job_id: 5, related_job: 'สัมภาษณ์ผู้บริหารประจำปี', wallet_id: 1 }),
      tx(106, day(-4), 'รายจ่าย', 'ค่าทีมงาน', 4500, 'สตูดิโอ', BANK, 'ผู้ช่วยช่างภาพ 2 คน', { job_id: 5, related_job: 'สัมภาษณ์ผู้บริหารประจำปี', wallet_id: 1 }),
      tx(107, day(-6), 'รายจ่าย', 'ค่าอุปกรณ์', 3290, 'สตูดิโอ', BANK, 'การ์ด CFexpress 160GB', { wallet_id: 1 }),
      tx(108, day(-8), 'โอนย้าย', 'โอนเงินภายใน', 5000, 'สตูดิโอ', BANK, 'ย้ายเข้าเงินสดกองถ่าย', { wallet_id: 1, transfer_id: 'tr-1' }),
      tx(109, day(-10), 'รายรับ', 'ขายฟุตเทจ', 1850.75, 'ส่วนตัว', HOME, 'ค่าลิขสิทธิ์ฟุตเทจ', { wallet_id: 2 })
    ];
    var inc = [0, 41000, 28500, 52000, 19000, 36500], exp = [0, 17800, 21400, 23900, 15250, 18700];
    for (var b = 1; b <= 5; b++) {
      t.push(tx(200 + b, monthDay(b, 12), 'รายรับ', 'ค่าจ้าง', inc[b], 'สตูดิโอ', BANK, 'ค่าจ้างงานถ่ายประจำเดือน', { wallet_id: 1 }));
      t.push(tx(210 + b, monthDay(b, 14), 'รายจ่าย', 'ค่าทีมงาน', exp[b], 'สตูดิโอ', BANK, 'ค่าทีมงาน', { wallet_id: 1 }));
      t.push(tx(220 + b, monthDay(b, 20), 'รายจ่าย', 'ค่าอาหาร', 3200 + b * 210, 'ส่วนตัว', HOME, 'ค่ากินอยู่', { wallet_id: 2 }));
    }
    return {
      categories: cats, transactions: t, wallets: wallets(48250.5, 12480, 3120),
      jobs: [
        job(1, 'ถ่ายคอนเสิร์ตปลายปี', 'วันถ่ายงาน', 0, { client: 'Moonlight Live', location: 'ลานหน้าเซ็นทรัลเวิลด์', budget: 20000, remark: '16:00 - 23:00' }),
        job(2, 'ตัดต่อไฮไลต์คอนเสิร์ต', 'วันตัดงาน', 1, { location: 'สตูดิโอ', budget: 8000, remark: '10:00 - 18:00' }),
        job(3, 'วิดีโอเปิดตัวรีสอร์ตเขาใหญ่', 'วันถ่ายงาน', 4, { client: 'รีสอร์ตภูตะวัน', end_date: day(5), location: 'เขาใหญ่ นครราชสีมา', budget: 45000, remark: '07:00 - 19:00' }),
        job(4, 'ส่งไฟล์โฆษณากาแฟดริป 30 วินาที', 'ส่งงาน', 2, { client: 'ดอยช้างโรสเตอร์', budget: 12000, remark: '17:00 - 18:00' }),
        job(5, 'สัมภาษณ์ผู้บริหารประจำปี', 'วันถ่ายงาน', -9, { budget: 24000, location: 'อาคารสาทร', remark: '09:00 - 15:00' }),
        job(6, 'ถ่ายสินค้าแบรนด์กระเป๋า', 'วันถ่ายงาน', -14, { client: 'Nari Studio', budget: 18000, location: 'สตูดิโอลาดพร้าว', remark: '09:00 - 17:00', paid_amount: 9000 }),
        job(7, 'ประชุมสตอรีบอร์ด MV', 'ประชุม', 3, { location: 'ออนไลน์', remark: '13:00 - 14:30' }),
        job(8, 'ประชุมรีวิวคัตแรก', 'ประชุม', 3, { location: 'คาเฟ่อารีย์', remark: '14:00 - 15:00' }),
        job(50, 'สำรองฟุตเทจลง NAS', 'สิ่งที่ต้องทำ', 0, { remark: '20:00' }),
        job(51, 'ชาร์จแบต V-mount 6 ก้อน', 'สิ่งที่ต้องทำ', 0, { is_complete: true })
      ],
      bills: [], equipment: [
        { id: 1, name: 'Sony FX3', cost: 129990, purchase_date: monthDay(5, 3) },
        { id: 2, name: 'Sony FE 24-70mm F2.8 GM II', cost: 79990, purchase_date: monthDay(4, 18) }],
      debts: [{ id: 1, name: 'ผ่อนเลนส์ 24-70 GM II', lender: 'KTC', original_principal: 79990, remaining_principal: 39995, interest_method: 'zero', interest_rate: 0, monthly_payment: 7999, due_day: 28, term_months: 10, paid_months: 5, default_wallet_id: 1, status: 'active' }],
      debt_payments: [],
      cards: [{ id: 1, name: 'KTC Visa Platinum', issuer: 'KTC', last_four: '4821', closing_day: 15, due_day: 5, credit_limit: 80000, current_balance: 12450, payment_mode: 'full' }],
      recurring_checklist_items: [
        { id: 1, title: 'ค่าเช่าสตูดิโอ', due_day: 28, amount: 9500, note: null, checked_period: null },
        { id: 2, title: 'Adobe Creative Cloud', due_day: 30, amount: 1927.5, note: 'ตัดบัตร', checked_period: null },
        { id: 3, title: 'ค่าอินเทอร์เน็ต', due_day: 5, amount: 799, note: null, checked_period: monthDay(0, 1).slice(0, 7) }],
      user_profiles: [{ id: user.id, onboarding_completed_at: '2026-01-01T00:00:00Z' }]
    };
  }

  function emptyData() {
    var d = normalData();
    ['transactions', 'jobs', 'bills', 'equipment', 'debts', 'cards', 'recurring_checklist_items'].forEach(function(k) { d[k] = []; });
    d.wallets = [{ id: 1, name: 'บัญชีรับงานหลัก', type: 'bank', color: '#168EA1', balance: 0, opening_balance: 0, is_archived: false, notes: null }];
    return d;
  }

  function build() {
    var d = normalData(), i;
    if (scenario === 'empty') return emptyData();
    if (scenario === 'new') { d = emptyData(); d.wallets = []; d.user_profiles = []; return d; }
    if (scenario === 'negative') { d.wallets = wallets(-15320.25, 890, 0); d.transactions = d.transactions.filter(function(t) { return t.type !== 'รายรับ'; }); return d; }
    if (scenario === 'large') {
      d.wallets = wallets(11111111.01, 1234567.89, 0);
      d.jobs[0].title = 'ถ่ายงานเปิดตัวผลิตภัณฑ์ประจำปีและวิดีโอสัมภาษณ์ผู้บริหารทุกสาขาทั่วประเทศ';
      d.jobs[0].budget = 12345678.9;
      d.transactions.unshift(
        tx(301, day(0), 'รายรับ', 'มัดจำ', 1234567.89, 'สตูดิโอ', BANK, 'มัดจำงวดแรกสำหรับงานสัมภาษณ์ผู้บริหารและถ่ายสารคดีองค์กรฉบับเต็ม', { job_id: 1, related_job: d.jobs[0].title, wallet_id: 1 }),
        tx(302, day(0), 'รายรับ', 'ค่าจ้าง', 12345678.9, 'สตูดิโอ', BANK, 'ค่าจ้างผลิตซีรีส์สารคดี', { wallet_id: 1 }),
        tx(303, day(0), 'รายจ่าย', 'ค่าทีมงาน', 1234567.89, 'สตูดิโอ', BANK, 'ค่าทีมงานโปรดักชันและโพสต์โปรดักชันทั้งโครงการ', { wallet_id: 1 }));
      return d;
    }
    if (scenario === 'many') {
      for (i = 0; i < 420; i++) {
        d.transactions.push(tx(1000 + i, day(-(i % 24)), i % 5 ? 'รายจ่าย' : 'รายรับ', i % 5 ? cats[4 + (i % 7)].name : 'ค่าจ้าง', 100 + (i * 37) % 4900,
          i % 3 ? 'สตูดิโอ' : 'ส่วนตัว', i % 3 ? BANK : HOME, 'รายการทดสอบที่ ' + (i + 1), { wallet_id: i % 3 ? 1 : 2 }));
      }
      for (i = 0; i < 6; i++) {
        d.jobs.push(job(300 + i, i < 2 ? 'ถ่ายคอนเสิร์ตปลายปี' : 'คิวงานวันเดียวกันที่ ' + (i + 1), ['วันถ่ายงาน', 'ประชุม', 'วันเดินทาง', 'วันตัดงาน', 'งานทั่วไป', 'วันพัก'][i], 0,
          { budget: 5000 + i * 1000, remark: i === 5 ? '' : (9 + i) + ':00 - ' + (11 + i) + ':00', location: 'จุดที่ ' + (i + 1) }));
      }
      for (i = 0; i < 8; i++) d.wallets.push({ id: 20 + i, name: 'กระเป๋าย่อย ' + (i + 1), type: 'e-wallet', color: '#888888', balance: 100 * (i + 1), opening_balance: 0, is_archived: false, notes: null });
      d.transactions.sort(function(a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : b.id - a.id); });
      return d;
    }
    return d;
  }

  var data = build();
  var writes = window.__previewWrites = [];
  var clone = function(v) { return JSON.parse(JSON.stringify(v === undefined ? null : v)); };
  var wait = function(value) { return new Promise(function(done) { setTimeout(function() { done(clone(value)); }, delay); }); };
  var FAIL = { data: null, error: { message: 'เครือข่ายขัดข้อง (จำลอง)' } };
  var walletById = function(id) { return data.wallets.find(function(w) { return w.id === Number(id); }); };

  function Query(table) { this.table = table; this.op = 'select'; this.filters = []; this.orders = []; }
  Query.prototype = {
    select: function() { return this; },
    order: function(col, opt) { this.orders.push([col, !opt || opt.ascending !== false]); return this; },
    range: function(a, b) { this.slice = [a, b + 1]; return this; },
    eq: function(col, v) { this.filters.push([col, v]); return this; },
    maybeSingle: function() { this.single = true; return this; },
    insert: function(rows) { this.op = 'insert'; this.rows = rows; return this; },
    upsert: function(row) { this.op = 'insert'; this.rows = [row]; return this; },
    update: function(patch) { this.op = 'update'; this.patch = patch; return this; },
    delete: function() { this.op = 'delete'; return this; },
    run: function() {
      var list = data[this.table] = data[this.table] || [], self = this;
      var hit = function(r) { return self.filters.every(function(f) { return String(r[f[0]]) === String(f[1]); }); };
      if (this.op !== 'select') {
        writes.push([this.op, this.table, clone(this.rows || this.patch || this.filters)]);
        if (failWrites && this.table !== 'user_profiles') return FAIL;
      }
      if (this.op === 'insert') {
        var added = this.rows.map(function(r) { return Object.assign({ created_at: new Date().toISOString() }, r, { id: r.id && self.table === 'user_profiles' ? r.id : ++nextId }); });
        data[this.table] = list.concat(added);
        return { data: added, error: null };
      }
      if (this.op === 'update') { list.filter(hit).forEach(function(r) { Object.assign(r, self.patch); }); return { data: null, error: null }; }
      if (this.op === 'delete') { data[this.table] = list.filter(function(r) { return !hit(r); }); return { data: null, error: null }; }
      var out = list.filter(hit);
      this.orders.slice().reverse().forEach(function(o) {
        out = out.slice().sort(function(a, b) { var x = a[o[0]], y = b[o[0]]; return (x === y ? 0 : (x > y || y == null ? 1 : -1)) * (o[1] ? 1 : -1); });
      });
      if (this.slice) out = out.slice(this.slice[0], this.slice[1]);
      return { data: this.single ? (out[0] || null) : out, error: null };
    },
    then: function(ok, bad) { var self = this; return wait(null).then(function() { return clone(self.run()); }).then(ok, bad); }
  };

  function signed(t) { return t.type === 'รายรับ' ? t.amount : -t.amount; }
  var rpcs = {
    get_my_app_access: function() { return { user_id: user.id, allowed: true, is_admin: false, status: 'approved' }; },
    execute_create_transaction: function(a) {
      var t = { id: ++nextId, date: a.p_date, type: a.p_type, category: a.p_category, amount: a.p_amount, details: a.p_details, related_job: a.p_related_job, job_id: a.p_job_id, wallet_id: a.p_wallet_id, request_id: a.p_request_id };
      data.transactions.unshift(t);
      var w = walletById(a.p_wallet_id); if (w) w.balance += signed(t);
      return { success: true, transaction: t, wallet_id: w && w.id, new_balance: w ? w.balance : null };
    },
    execute_update_transaction: function(a) {
      var t = data.transactions.find(function(x) { return x.id === a.p_tx_id; }), old = walletById(t.wallet_id);
      if (old) old.balance -= signed(t);
      Object.assign(t, { date: a.p_date, type: a.p_type, category: a.p_category, amount: a.p_amount, details: a.p_details, related_job: a.p_related_job || null, job_id: a.p_job_id, wallet_id: a.p_wallet_id });
      var w = walletById(a.p_wallet_id); if (w) w.balance += signed(t);
      return { success: true, transaction: t, old_wallet_id: old && old.id, old_wallet_balance: old ? old.balance : null, new_wallet_id: w && w.id, new_wallet_balance: w ? w.balance : null };
    },
    execute_delete_transaction: function(a) {
      var t = data.transactions.find(function(x) { return x.id === a.p_tx_id; }), w = t && walletById(t.wallet_id);
      if (!t) return { success: true, status: 'ALREADY_DELETED' };
      if (w) w.balance -= signed(t);
      data.transactions = data.transactions.filter(function(x) { return x !== t; });
      return { success: true, wallet_id: w && w.id, new_balance: w ? w.balance : null };
    },
    execute_wallet_transfer: function(a) {
      walletById(a.p_from_id).balance -= a.p_amount + (a.p_fee || 0); walletById(a.p_to_id).balance += a.p_amount;
      data.transactions.unshift({ id: ++nextId, date: a.p_date, type: 'โอนย้าย', category: 'โอนเงินภายใน', amount: a.p_amount, details: '[สตูดิโอ | ' + walletById(a.p_from_id).name + '] ' + (a.p_note || 'โอนไป ' + walletById(a.p_to_id).name), wallet_id: a.p_from_id, transfer_id: 'tr-' + nextId });
      return { success: true };
    },
    cancel_wallet_transfer: function(a) { data.transactions = data.transactions.filter(function(t) { return t.transfer_id !== a.p_transfer_id; }); return { success: true }; },
    execute_wallet_reconciliation: function(a) { var w = walletById(a.p_wallet_id); w.balance = a.p_actual_balance; return { success: true, status: 'ADJUSTED', wallet_id: w.id, new_balance: w.balance }; },
    toggle_recurring_checklist_item: function(a) { data.recurring_checklist_items.forEach(function(i) { if (i.id === a.p_item_id) i.checked_period = a.p_check ? a.p_expected_period : null; }); return { success: true }; },
    execute_debt_payment: function(a) { var d = data.debts.find(function(x) { return x.id === a.p_debt_id; }); d.remaining_principal -= a.p_principal_amount; walletById(a.p_wallet_id).balance -= a.p_total_amount; return { success: true }; },
    create_wallet: function(a) { var w = { id: ++nextId, name: a.p_name, type: a.p_type, color: a.p_color, balance: a.p_opening_balance, opening_balance: a.p_opening_balance, is_archived: false, notes: a.p_notes }; data.wallets.push(w); return { success: true, wallet: w }; },
    update_wallet_details: function(a) { var w = walletById(a.p_wallet_id); Object.assign(w, { name: a.p_name, type: a.p_type, color: a.p_color, notes: a.p_notes }); return { success: true, wallet: w }; },
    set_wallet_logo: function(a) { var w = walletById(a.p_wallet_id); w.logo = a.p_logo; return { success: true, wallet: w }; },
    set_wallet_archived: function(a) { var w = walletById(a.p_wallet_id); w.is_archived = a.p_archived; return { success: true, wallet: w }; },
    delete_wallet: function(a) { return { success: false, status: 'WALLET_HAS_HISTORY', message: 'กระเป๋านี้มีประวัติรายการอยู่ จึงลบไม่ได้' }; },
    complete_onboarding: function() { return { success: true }; }
  };

  var signedIn = query.get('signedout') !== '1';
  window.supabase = { createClient: function() {
    var session = function() { return signedIn ? { user: user } : null; }, listeners = [];
    var emit = function(ev) { listeners.forEach(function(fn) { fn(ev, session()); }); };
    return {
      from: function(table) { return new Query(table); },
      rpc: function(name, args) {
        if (name !== 'get_my_app_access') writes.push(['rpc', name, clone(args)]);
        return wait(null).then(function() {
          if (failWrites && name !== 'get_my_app_access') return clone(FAIL);
          return rpcs[name] ? { data: clone(rpcs[name](args || {})), error: null } : { data: null, error: { message: 'RPC ' + name + ' ไม่มีในตัวจำลอง' } };
        });
      },
      channel: function() { var c = { on: function() { return c; }, subscribe: function() { return c; } }; return c; },
      auth: {
        getSession: function() { return wait({ data: { session: session() } }); },
        onAuthStateChange: function(fn) { listeners.push(fn); return { data: { subscription: { unsubscribe: function() {} } } }; },
        signInWithPassword: function() { signedIn = true; emit('SIGNED_IN'); return wait({ data: { session: session(), user: user }, error: null }); },
        signOut: function() { signedIn = false; emit('SIGNED_OUT'); return wait({ error: null }); },
        signUp: function() { return wait({ data: { user: user }, error: null }); },
        updateUser: function() { return wait({ data: { user: user }, error: null }); },
        resetPasswordForEmail: function() { return wait({ error: null }); }
      }
    };
  } };
})();
