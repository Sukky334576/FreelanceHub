// Wallet management UI. Every write goes through a server RPC:
//   create_wallet, update_wallet_details, set_wallet_archived, delete_wallet,
//   set_wallet_logo.
// The browser never writes the wallets table directly and never sets a
// balance; balance corrections go through the reconciliation screen, which
// records a ledger adjustment. Local state changes only after the server
// confirms, so a failed save keeps the form open with the user's input.
var walletMutationBusy = false;

function walletErrorMessage(error) {
  var raw = (error && (error.message || String(error))) || '';
  var known = [
    ['INVALID_WALLET_NAME', 'ชื่อกระเป๋าเงินต้องมี 1-80 ตัวอักษร'],
    ['INVALID_WALLET_TYPE', 'ประเภทกระเป๋าเงินไม่ถูกต้อง'],
    ['INVALID_WALLET_COLOR', 'รูปแบบสีไม่ถูกต้อง กรุณาเลือกสีใหม่'],
    ['INVALID_WALLET_LOGO', 'รูปโลโก้ใช้ไม่ได้หรือใหญ่เกินไป กรุณาเลือกรูปใหม่'],
    ['INVALID_WALLET_NOTES', 'หมายเหตุยาวเกิน 500 ตัวอักษร'],
    ['INVALID_OPENING_BALANCE', 'ยอดเงินตั้งต้นไม่ถูกต้องหรือมากเกินไป'],
    ['WALLET_NOT_FOUND', 'ไม่พบกระเป๋าเงินนี้ กรุณารีเฟรชหน้าแล้วลองใหม่'],
    ['ACCESS_NOT_APPROVED', 'บัญชีนี้ยังไม่ได้รับอนุมัติให้ใช้งาน'],
    ['Unauthorized', 'กรุณาเข้าสู่ระบบใหม่อีกครั้ง']
  ];
  for (var i = 0; i < known.length; i++) {
    if (raw.indexOf(known[i][0]) !== -1) return known[i][1];
  }
  return 'ติดต่อเซิร์ฟเวอร์ไม่สำเร็จ' + (raw ? ' (' + raw + ')' : '') + ' กรุณาลองใหม่อีกครั้ง';
}

// Returns null when the RPC succeeded, otherwise a Thai message to show.
function walletRpcFailure(res) {
  if (!res) return walletErrorMessage(null);
  if (res.error) return walletErrorMessage(res.error);
  var data = res.data;
  if (!data || data.success !== true) {
    return (data && data.message) || 'ยังยืนยันผลการบันทึกไม่ได้ กรุณารีเฟรชหน้าแล้วตรวจสอบก่อนลองใหม่';
  }
  return null;
}

function removeWalletFromState(id) {
  var keep = function(w) { return Number(w.id) !== Number(id); };
  appData.wallets = (appData.wallets || []).filter(keep);
  appData.archivedWallets = (appData.archivedWallets || []).filter(keep);
}

// Put a server-confirmed wallet row into the active or archived list.
function applyWalletRow(row) {
  if (!row || row.id === undefined || row.id === null) return;
  row.id = Number(row.id);
  removeWalletFromState(row.id);
  var list = row.is_archived ? appData.archivedWallets : appData.wallets;
  list.push(row);
  list.sort(function(a, b) { return Number(a.id) - Number(b.id); });
}

function refreshWalletViews() {
  saveWalletsToLocal();
  renderDashboard();
  populateAllWalletSelects();
  if (typeof renderTransactions === 'function') renderTransactions(); // its rows show the account logos
}

// ---------------------------------------------------------------------------
// Logos. A logo is a small picture stored with the wallet as a data URL. Only
// raster formats are accepted (the server checks the same pattern and size).
// Pages refer to it by class, so a long list never repeats the picture itself.
// ---------------------------------------------------------------------------
var WALLET_LOGO_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+\/]+={0,2}$/;
var WALLET_LOGO_SIZE = 144;
var WALLET_LOGO_MAX = 40000;
var walletLogoRequest = 0;

function isWalletLogo(value) {
  return typeof value === 'string' && value.length <= WALLET_LOGO_MAX && WALLET_LOGO_PATTERN.test(value);
}

function walletIconClass(type) {
  return type === 'cash' ? 'fa-money-bill-wave' : (type === 'e-wallet' ? 'fa-mobile-screen' : 'fa-building-columns');
}

// The square in front of an account name: its logo, or the icon of its type.
function walletMarkHtml(w) {
  return isWalletLogo(w.logo)
    ? '<span class="wallet-mark has-logo wallet-logo-' + Number(w.id) + '" aria-hidden="true"></span>'
    : '<span class="wallet-mark" aria-hidden="true"><i class="fa-solid ' + walletIconClass(w.type) + '"></i></span>';
}

// The small logo beside an account name inside a line of text. Empty without a logo.
function walletInlineLogo(w) {
  return w && isWalletLogo(w.logo) ? '<span class="wallet-logo-inline wallet-logo-' + Number(w.id) + '" aria-hidden="true"></span>' : '';
}

// The wallet of an entry: by id, or by exact name for entries saved without one.
function findTxWallet(t, accountName) {
  var all = (appData.wallets || []).concat(appData.archivedWallets || []);
  if (t.wallet_id) return all.find(function(w) { return Number(w.id) === Number(t.wallet_id); }) || null;
  return all.find(function(w) { return w.name === accountName; }) || null;
}

function syncWalletLogoStyles() {
  var el = document.getElementById('walletLogoStyles');
  if (!el) return;
  var css = (appData.wallets || []).concat(appData.archivedWallets || []).filter(function(w) { return isWalletLogo(w.logo); })
    .map(function(w) { return '.wallet-logo-' + Number(w.id) + '{background-image:url("' + w.logo + '")}'; }).join('\n');
  if (el.textContent !== css) el.textContent = css;
}

// Shrinks any picture the phone can open to a small square on white. Nearly square
// pictures fill it; wide or tall ones are shown whole, never cut off.
function makeWalletLogo(file) {
  return new Promise(function(resolve, reject) {
    var url = URL.createObjectURL(file), img = new Image();
    img.onload = function() {
      try {
        var size = WALLET_LOGO_SIZE, w = img.naturalWidth || size, h = img.naturalHeight || size, ratio = w / h;
        var scale = (ratio > 0.9 && ratio < 1.12 ? Math.max : Math.min)(size / w, size / h);
        var canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, size, size);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (size - w * scale) / 2, (size - h * scale) / 2, w * scale, h * scale);
        var out = canvas.toDataURL('image/png');
        if (out.length > 20000) out = canvas.toDataURL('image/jpeg', 0.9);
        if (out.length > WALLET_LOGO_MAX) out = canvas.toDataURL('image/jpeg', 0.7);
        if (!isWalletLogo(out)) throw new Error('INVALID_WALLET_LOGO');
        resolve(out);
      } catch (err) { reject(err); } finally { URL.revokeObjectURL(url); }
    };
    img.onerror = function() { URL.revokeObjectURL(url); reject(new Error('INVALID_WALLET_LOGO')); };
    img.src = url;
  });
}

function setWalletLogoField(logo) {
  walletLogoRequest++; // a picture still being prepared belongs to the previous choice
  document.getElementById('walletLogoData').value = isWalletLogo(logo) ? logo : '';
  renderWalletLogoPreview();
}

function renderWalletLogoPreview() {
  var logo = document.getElementById('walletLogoData').value;
  var box = document.getElementById('walletLogoPreview');
  box.className = 'wallet-mark large' + (logo ? ' has-logo' : '');
  box.style.backgroundImage = logo ? 'url("' + logo + '")' : '';
  box.innerHTML = logo ? '' : '<i class="fa-solid ' + walletIconClass(document.getElementById('walletTypeInput').value) + '"></i>';
  document.getElementById('walletLogoPickText').textContent = logo ? 'เปลี่ยนรูป' : 'เลือกรูป';
  document.getElementById('walletLogoRemove').style.display = logo ? '' : 'none';
}

async function onWalletLogoPicked(input) {
  var file = input.files && input.files[0];
  input.value = ''; // the same file can be picked again
  if (!file) return;
  var request = ++walletLogoRequest;
  try {
    var logo = await makeWalletLogo(file);
    if (request === walletLogoRequest) setWalletLogoField(logo);
  } catch (err) {
    if (request === walletLogoRequest) alert('เปิดรูปนี้ไม่ได้ กรุณาเลือกรูป PNG หรือ JPG');
  }
}

// Returns null when the logo is saved, otherwise a Thai message to show.
async function saveWalletLogo(id, logo) {
  try {
    var res = await db.rpc('set_wallet_logo', { p_wallet_id: Number(id), p_logo: logo || null });
    var failure = walletRpcFailure(res);
    if (failure) return failure;
    if (!res.data.wallet) return 'ยังยืนยันผลการบันทึกไม่ได้ กรุณารีเฟรชหน้าแล้วตรวจสอบ';
    applyWalletRow(res.data.wallet);
    return null;
  } catch (err) {
    return walletErrorMessage(err);
  }
}

function setWalletModalMode(wallet) {
  var isEdit = !!wallet;
  var show = function(id, visible, display) {
    var el = document.getElementById(id);
    if (el) el.style.display = visible ? (display || 'block') : 'none';
  };
  var actual = document.getElementById('walletActualBalanceInput');
  if (actual) actual.readOnly = isEdit;
  var label = document.getElementById('walletActualLabelText');
  if (label) label.textContent = isEdit ? 'ยอดเงินในระบบตอนนี้ (บาท)' : 'ยอดเงินในบัญชีจริงตอนนี้ (บาท) *';
  var hint = document.getElementById('walletActualHint');
  if (hint) {
    hint.textContent = isEdit
      ? 'แก้ยอดจากหน้านี้ไม่ได้ ถ้ายอดไม่ตรงกับบัญชีจริง ให้ใช้ "กระทบยอด" ระบบจะบันทึกรายการปรับยอดให้'
      : 'กรอกยอดคงเหลือตามสมุดบัญชี/แอปธนาคารจริง ระบบจะใช้เป็นยอดตั้งต้นของกระเป๋านี้ และไม่นับเป็นรายรับ';
  }
  show('walletReconLink', isEdit, 'inline-flex');
  show('walletOpeningGroup', isEdit);
  show('btnDeleteWallet', isEdit, 'flex');
  show('btnArchiveWallet', isEdit, 'flex');
}

function openAddWalletModal() {
  document.getElementById('walletEditId').value = '';
  document.getElementById('walletModalTitle').textContent = 'เพิ่มกระเป๋าเงินใหม่';
  document.getElementById('walletNameInput').value = '';
  document.getElementById('walletTypeInput').value = 'bank';
  document.getElementById('walletActualBalanceInput').value = '0.00';
  document.getElementById('walletOpeningInput').value = '0.00';
  document.getElementById('walletColorInput').value = '#168EA1';
  document.getElementById('walletNotesInput').value = '';
  setWalletLogoField('');
  setWalletModalMode(null);
  document.getElementById('walletModal').classList.add('active');
}

function openEditWallet(id) {
  var w = (appData.wallets || []).find(function(item) { return item.id === id; });
  if (!w) return;
  document.getElementById('walletEditId').value = w.id;
  document.getElementById('walletModalTitle').textContent = 'แก้ไขกระเป๋าเงิน / บัญชี';
  document.getElementById('walletNameInput').value = w.name;
  document.getElementById('walletTypeInput').value = w.type || 'bank';
  document.getElementById('walletActualBalanceInput').value = (parseFloat(w.balance) || 0).toFixed(2);
  document.getElementById('walletOpeningInput').value = (parseFloat(w.opening_balance) || 0).toFixed(2);
  document.getElementById('walletColorInput').value = w.color || '#168EA1';
  document.getElementById('walletNotesInput').value = w.notes || '';
  setWalletLogoField(w.logo);
  setWalletModalMode(w);
  document.getElementById('walletModal').classList.add('active');
}

function openReconFromWalletModal() {
  var id = parseInt(document.getElementById('walletEditId').value, 10);
  if (!id) return;
  closeAllDrawers();
  openWalletReconModal(id);
}

function readWalletAmount(inputId) {
  var text = String(document.getElementById(inputId).value || '').trim();
  var value = Number(text);
  return (text === '' || !Number.isFinite(value)) ? null : value;
}

async function handleSaveWallet(e) {
  e.preventDefault();
  if (walletMutationBusy) return;
  if (!currentUser) {
    alert('กรุณาเข้าสู่ระบบก่อนบันทึกกระเป๋าเงิน');
    return;
  }
  var id = document.getElementById('walletEditId').value;
  var name = document.getElementById('walletNameInput').value.trim();
  var type = document.getElementById('walletTypeInput').value;
  var color = document.getElementById('walletColorInput').value;
  var notes = document.getElementById('walletNotesInput').value.trim();
  var logo = document.getElementById('walletLogoData').value || '';
  if (!name) {
    alert('กรุณากรอกชื่อกระเป๋าเงิน/บัญชี');
    return;
  }

  var rpcName, params;
  if (id) {
    var numId = parseInt(id, 10);
    var existing = (appData.wallets || []).find(function(item) { return item.id === numId; });
    if (!existing) {
      alert('ไม่พบกระเป๋าเงินนี้ กรุณารีเฟรชหน้าแล้วลองใหม่');
      return;
    }
    var opening = readWalletAmount('walletOpeningInput');
    if (opening === null) {
      alert('กรุณากรอกยอดเงินตั้งต้นเป็นตัวเลข หากเป็นศูนย์ให้กรอก 0');
      return;
    }
    rpcName = 'update_wallet_details';
    params = { p_wallet_id: numId, p_name: name, p_type: type, p_color: color, p_notes: notes || null };
    // Send the opening balance only when the user changed it; the server
    // refuses the change once the wallet has history.
    if (Math.abs(opening - (parseFloat(existing.opening_balance) || 0)) >= 0.005) {
      params.p_opening_balance = opening;
    }
  } else {
    var startBalance = readWalletAmount('walletActualBalanceInput');
    if (startBalance === null) {
      alert('กรุณากรอกยอดเงินเป็นตัวเลข หากเป็นศูนย์ให้กรอก 0');
      return;
    }
    rpcName = 'create_wallet';
    params = { p_name: name, p_type: type, p_opening_balance: startBalance,
      p_opening_date: getTodayDateStr(), p_color: color, p_notes: notes || null };
  }

  var mutationToken = currentSessionGeneration;
  var mutationUserId = currentUser.id;
  var btn = document.getElementById('btnSubmitWallet');
  walletMutationBusy = true;
  if (btn) btn.disabled = true;
  try {
    var res = await db.rpc(rpcName, params);
    if (!isMutationSessionValid(mutationToken, mutationUserId)) return;
    var failure = walletRpcFailure(res);
    if (failure || !res.data.wallet) {
      // Keep the drawer open so nothing the user typed is lost.
      alert('บันทึกกระเป๋าเงินไม่สำเร็จ\n' + (failure || 'ยังยืนยันผลการบันทึกไม่ได้ กรุณารีเฟรชหน้าแล้วตรวจสอบ'));
      return;
    }
    var saved = res.data.wallet;
    applyWalletRow(saved);
    if (logo !== (saved.logo || '')) {
      var logoFailure = await saveWalletLogo(saved.id, logo);
      if (!isMutationSessionValid(mutationToken, mutationUserId)) return;
      if (logoFailure) {
        // The account itself is saved. Stay on it, so trying again never creates a second one.
        refreshWalletViews();
        openEditWallet(Number(saved.id));
        setWalletLogoField(logo);
        alert('บันทึกข้อมูลบัญชีแล้ว แต่บันทึกโลโก้ไม่สำเร็จ\n' + logoFailure);
        return;
      }
    }
    closeAllDrawers();
    showToast('บันทึกกระเป๋าเงินเรียบร้อยแล้ว');
    refreshWalletViews();
  } catch (err) {
    if (!isMutationSessionValid(mutationToken, mutationUserId)) return;
    alert('บันทึกกระเป๋าเงินไม่สำเร็จ\n' + walletErrorMessage(err));
  } finally {
    walletMutationBusy = false;
    if (btn) btn.disabled = false;
  }
}

function formatWalletBaht(value) {
  var n = parseFloat(value) || 0;
  return (n < 0 ? '−฿' : '฿') + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Hide (archive) or restore a wallet. Returns true when the server confirmed.
async function setWalletArchived(id, archived, skipConfirm) {
  if (walletMutationBusy || !currentUser) return false;
  var source = archived ? appData.wallets : appData.archivedWallets;
  var w = (source || []).find(function(item) { return Number(item.id) === Number(id); });
  if (!w) return false;
  if (archived && !skipConfirm) {
    var bal = parseFloat(w.balance) || 0;
    var warn = 'ซ่อนกระเป๋าเงิน "' + w.name + '" หรือไม่?\n\nประวัติรายการทั้งหมดยังอยู่ และนำกลับมาใช้ได้ภายหลัง';
    if (Math.abs(bal) >= 0.005) {
      warn += '\n\nยอดคงเหลือ ' + formatWalletBaht(bal) + ' จะไม่ถูกนับรวมในยอดเงินทั้งหมดระหว่างที่ซ่อนไว้';
    }
    if (!confirm(warn)) return false;
  }
  var mutationToken = currentSessionGeneration;
  var mutationUserId = currentUser.id;
  walletMutationBusy = true;
  try {
    var res = await db.rpc('set_wallet_archived', { p_wallet_id: Number(id), p_archived: !!archived });
    if (!isMutationSessionValid(mutationToken, mutationUserId)) return false;
    var failure = walletRpcFailure(res);
    if (failure || !res.data.wallet) {
      alert((archived ? 'ซ่อนกระเป๋าเงินไม่สำเร็จ\n' : 'นำกระเป๋าเงินกลับมาใช้ไม่สำเร็จ\n') +
        (failure || 'ยังยืนยันผลไม่ได้ กรุณารีเฟรชหน้าแล้วตรวจสอบ'));
      return false;
    }
    applyWalletRow(res.data.wallet);
    closeAllDrawers();
    showToast(archived ? 'ซ่อนกระเป๋าเงินเรียบร้อยแล้ว' : 'นำกระเป๋าเงินกลับมาใช้แล้ว');
    refreshWalletViews();
    return true;
  } catch (err) {
    if (!isMutationSessionValid(mutationToken, mutationUserId)) return false;
    alert((archived ? 'ซ่อนกระเป๋าเงินไม่สำเร็จ\n' : 'นำกระเป๋าเงินกลับมาใช้ไม่สำเร็จ\n') + walletErrorMessage(err));
    return false;
  } finally {
    walletMutationBusy = false;
  }
}

function restoreWallet(id) {
  return setWalletArchived(id, false, true);
}

async function deleteWallet(id) {
  if (walletMutationBusy || !currentUser) return;
  var w = (appData.wallets || []).find(function(item) { return item.id === id; });
  if (!w) return;
  if (!confirm('คุณแน่ใจหรือไม่ว่าต้องการลบกระเป๋าเงิน "' + w.name + '"?')) return;

  var mutationToken = currentSessionGeneration;
  var mutationUserId = currentUser.id;
  var offerArchive = null;
  walletMutationBusy = true;
  try {
    var res = await db.rpc('delete_wallet', { p_wallet_id: id });
    if (!isMutationSessionValid(mutationToken, mutationUserId)) return;
    var data = res && res.data;
    if (res && !res.error && data && data.success === false &&
        (data.status === 'WALLET_HAS_HISTORY' || data.status === 'WALLET_REFERENCED')) {
      offerArchive = data.message || 'กระเป๋านี้ยังถูกใช้งานอยู่ จึงลบไม่ได้';
    } else {
      var failure = walletRpcFailure(res);
      if (failure || data.status !== 'DELETED') {
        alert('ลบกระเป๋าเงินไม่สำเร็จ\n' + (failure || 'ยังยืนยันผลไม่ได้ กรุณารีเฟรชหน้าแล้วตรวจสอบ'));
        return;
      }
      removeWalletFromState(id);
      closeAllDrawers();
      showToast('ลบกระเป๋าเงินเรียบร้อยแล้ว');
      refreshWalletViews();
    }
  } catch (err) {
    if (!isMutationSessionValid(mutationToken, mutationUserId)) return;
    alert('ลบกระเป๋าเงินไม่สำเร็จ\n' + walletErrorMessage(err));
    return;
  } finally {
    walletMutationBusy = false;
  }

  if (offerArchive && confirm(offerArchive + '\n\nต้องการซ่อนกระเป๋านี้แทนหรือไม่? ประวัติรายการจะยังอยู่ครบ')) {
    await setWalletArchived(id, true, true);
  }
}

function onDeleteCurrentWallet() {
  var id = document.getElementById('walletEditId').value;
  if (id) deleteWallet(parseInt(id, 10));
}

function onArchiveCurrentWallet() {
  var id = document.getElementById('walletEditId').value;
  if (id) setWalletArchived(parseInt(id, 10), true, false);
}

function renderArchivedWallets() {
  var box = document.getElementById('dashArchivedWallets');
  if (!box) return;
  var list = appData.archivedWallets || [];
  if (list.length === 0) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  var hidden = (typeof isBalanceHidden !== 'undefined') && isBalanceHidden;
  var rows = list.map(function(w) {
    return '<div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 0; border-top:1px solid var(--color-border);">' +
      walletMarkHtml(w) +
      '<div style="flex:1 1 0; min-width:0;">' +
        '<div style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">' + escapeHtml(w.name) + '</div>' +
        '<div class="tabular-nums" style="font-size:0.8rem; color:var(--color-text-secondary);">' +
          (hidden ? '฿ ••••••' : formatWalletBaht(w.balance)) + '</div>' +
      '</div>' +
      '<button type="button" class="wallet-quick-btn" style="flex:0 0 auto;" onclick="restoreWallet(' + Number(w.id) + ')">' +
        '<i class="fa-solid fa-rotate-left"></i> นำกลับมาใช้</button>' +
    '</div>';
  }).join('');
  box.innerHTML = '<details><summary style="cursor:pointer; font-size:0.85rem; color:var(--color-text-secondary); padding:6px 0;">' +
    '<i class="fa-solid fa-box-archive"></i> กระเป๋าที่ซ่อนไว้ (' + list.length + ')</summary>' + rows + '</details>';
  box.style.display = 'block';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { walletErrorMessage: walletErrorMessage, walletRpcFailure: walletRpcFailure };
}
