'use strict';
// Regression tests for the December 2026 redesign: source checks plus the real slip parser. No network.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('index.html'), css = read('css/design-system.css'), slip = require('../js/slip-parser.js');
const body = name => { const a = html.search(new RegExp(`(async )?function ${name}\\(`)); assert.ok(a > 0, name + ' exists'); const rest = html.slice(a); return rest.slice(0, rest.indexOf('\n    }\n') + 6); };
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('PASS: ' + name); };

test('money is never read as a slip time, and a missing time stays missing', () => {
  const time = t => slip.extractDateAndTime(t).time;
  for (const t of ['ค่าธรรมเนียม 0.00 บาท', 'จำนวน 12.50 THB', 'ยอด 1,234.56', '25 ธ.ค. 2569']) assert.equal(time(t), null, t);
  assert.equal(time('25 ธ.ค. 2569 14:35 น.\nค่าธรรมเนียม 0.00 บาท'), '14:35');
  assert.equal(time('ค่าธรรมเนียม 0.00 บาท\n25 ธ.ค. 69 14.35 น.'), '14:35');
  assert.equal(time('25 ธ.ค. 69 - 09:05:22'), '09:05');
  assert.doesNotMatch(body('handleSlipFilesSelected'), /12:00/);
  assert.match(body('renderSlipDrafts'), /ไม่พบข้อมูลเวลาในสลิป/);
});

test('scripts stay loadable on older iPhones (no look-behind)', () => {
  for (const f of ['js/slip-parser.js', 'index.html']) assert.doesNotMatch(read(f), /\(\?<[=!]/, f);
});

test('every money form refuses a second save while the first one runs', () => {
  assert.match(body('handleSaveTx'), /if \(btnSubmit\.disabled\) return;/);
  assert.match(body('handleSaveJob'), /if \(btnSubmit\.disabled\) return;/);
  assert.match(body('handleInternalTransfer'), /btnSubmit && btnSubmit\.disabled\) return;/);
  for (const [fn, key] of [['handleRecordDebtPayment', 'payDebt'], ['handleSaveDebt', 'debts'], ['handleSaveCard', 'cards']]) {
    assert.match(body(fn), new RegExp(`beginSave\\('${key}', e\\)\\) return;`)); assert.match(body(fn), new RegExp(`endSave\\('${key}', e\\)`));
  }
});

test('an entry cannot be saved without its wallet while wallets are still loading', () => {
  assert.match(body('handleSaveTx'), /!editId && !walletId && _activeLoadPromise/);
});

test('+ opens the same seven choices on every page and never exports', () => {
  const nav = /<button[^>]*id="navAddBtn"[^>]*>/.exec(html)[0];
  assert.match(nav, /onclick="openQuickCreate\(\)"/);
  assert.doesNotMatch(body('openQuickCreate'), /xcel/);
  for (const t of ['สแกนสลิป', 'บันทึกรายจ่าย', 'บันทึกรายรับ', 'เพิ่มคิวงาน', 'โอนระหว่างกระเป๋า', 'เพิ่มสิ่งที่ต้องทำ', 'ออกเอกสาร']) assert.ok(body('openQuickCreate').includes(t) || html.slice(html.indexOf('id="quickCreateDrawer"'), html.indexOf('id="detailDrawer"')).includes(t), t);
});

test('forms with typed data ask before closing', () => {
  assert.match(body('requestCloseDrawers'), /isDrawerDirty/);
  for (const id of ['txDrawer', 'jobDrawer', 'transferModal', 'debtModal', 'payDebtModal', 'walletModal']) assert.match(html, new RegExp(`CONFIRM_CLOSE[^;]*'${id}'`), id);
});

test('the bottom bar labels and the fonts stay as they were', () => {
  const nav = /<nav[^>]*(?:mobile|bottom)[^>]*>[\s\S]*?<\/nav>/.exec(html)[0];
  assert.deepEqual([...nav.matchAll(/<span[^>]*>([^<]+)<\/span>/g)].map(m => m[1].trim()).filter(Boolean), ['หน้าหลัก', 'งาน', 'บันทึกเงิน', 'เพิ่มเติม']);
  assert.match(css, /--bottom-nav-label-size: 11px;/); assert.match(css, /--bottom-nav-height: 72px;/);
  assert.match(css, /--font-sans: "Inter", "LINE Seed Sans TH", "Noto Sans Thai"/);
});

test('no sheet rule ignores the soft keyboard height', () => {
  assert.match(html, /setProperty\('--kb'/);
  const rule = /body\.keyboard-open \.drawer-sheet[^{]*\{([^}]*)\}/.exec(css);
  assert.match(rule[1], /var\(--kb/);
});

test('motion is short and respects reduced motion', () => {
  assert.match(css, /--dur-fast: 150ms;/); assert.match(css, /--dur-slow: 250ms;/); assert.match(css, /prefers-reduced-motion/);
});
test('icons have the right sizes, are opaque for iPhone, and every link asks for the same version', () => {
  for (const [f, size] of [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['icon-1024.png', 1024], ['favicon.png', 64]]) {
    const png = fs.readFileSync(path.join(__dirname, '..', f));
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], f);
    assert.ok([2, 3].includes(png[25]), f + ' has no alpha channel');
  }
  const versions = new Set([...(html + read('manifest.json')).matchAll(/(?:favicon|apple-touch-icon|icon-\d+)\.png(\?v=[\w-]+)?/g)].map(m => m[1]));
  assert.equal(versions.size, 1); assert.ok(![...versions].includes(undefined));
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="apple-touch-icon\.png\?v=/);
});

test('sign-in fields leave room for their icon', () => {
  assert.match(css.slice(css.lastIndexOf('.login-gate-input {', css.length)), /^\.login-gate-input \{ padding-left: 48px !important; \}/);
});

test('cards, buttons and the balance card keep their shade and shadow in both themes', () => {
  const dark = css.slice(css.indexOf(':root[data-theme="dark"] {')), light = css.slice(0, css.indexOf(':root[data-theme="dark"] {'));
  for (const theme of [light, dark]) {
    assert.match(theme, /--hero-gradient: linear-gradient/); assert.match(theme, /--card-shade: linear-gradient/); assert.match(theme, /--button-shade: linear-gradient/);
    assert.doesNotMatch(/--shadow-card: ([^;]+);/.exec(theme)[1], /^none/);
  }
});

test('nothing at the top of the phone screen is blurred', () => {
  // iOS 26+ blurs whatever runs under a translucent status bar, and skips a flat, solid bar.
  assert.doesNotMatch(html, /apple-mobile-web-app-status-bar-style/);
  const headers = [...css.matchAll(/^\.mobile-header \{([^}]*)\}/gm)].map(m => m[1]).join(';');
  assert.match(headers, /background: var\(--background\);/); assert.doesNotMatch(headers, /blur\(|color-mix|transparent/);
  assert.match(headers, /padding-top: calc\(var\(--top-inset\)/);
  assert.doesNotMatch(read('css/app-ui.css'), /data-theme="dark"\] \.mobile-header/, 'no older rule may repaint the bar in dark mode');
  // The browser bar colour and the header colour must match, or a seam shows under the clock.
  const theme = read('js/theme.js'), bg = [...css.matchAll(/^  --background: (#\w+);/gm)].map(m => m[1]);
  assert.deepEqual(bg, ['#F5F5F7', '#121212']); for (const c of bg) assert.ok(theme.includes(c), c);
});
console.log(`ALL ${n} REDESIGN TESTS PASSED`);
