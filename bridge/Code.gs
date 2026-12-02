// Paste into a spreadsheet-bound Apps Script project. Run setupFVTT once.
function setupFVTT() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book) throw new Error("Open Apps Script from the target spreadsheet.");
  const props = PropertiesService.getScriptProperties();
  const ui = SpreadsheetApp.getUi();
  let target = props.getProperty("book");
  if (!target) {
    const answer = ui.prompt("FVTT", "貼上目標角色試算表網址；使用目前試算表可留白。 / Target spreadsheet URL (blank for this spreadsheet).", ui.ButtonSet.OK_CANCEL);
    if (answer.getSelectedButton() !== ui.Button.OK) return;
    const url = answer.getResponseText().trim();
    const match = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]+)(?:\/|$)/.exec(url);
    if (url && !match) { ui.alert("請貼上 Google 試算表網址。 / Enter a Google Sheets URL."); return; }
    target = url ? match[1] : book.getId();
    SpreadsheetApp.openById(target).getId();
  }
  const key = props.getProperty("key") || Utilities.getUuid() + Utilities.getUuid();
  props.setProperties({book: target, key: key});
  showFVTTMenu();
  SpreadsheetApp.getUi().alert("FVTT 配對金鑰 / Pairing key", key, SpreadsheetApp.getUi().ButtonSet.OK);
}

function resetFVTTTab() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const target = props.getProperty("book");
  if (!target) return;
  let tab = book.getActiveSheet();
  if (book.getId() !== target) {
    const answer = ui.prompt("FVTT", "目標分頁名稱 / Target tab name", ui.ButtonSet.OK_CANCEL);
    if (answer.getSelectedButton() !== ui.Button.OK) return;
    tab = SpreadsheetApp.openById(target).getSheetByName(answer.getResponseText().trim());
    if (!tab) { ui.alert("找不到分頁 / Tab not found"); return; }
  }
  if (ui.alert("FVTT", tab.getName() + " — 解除分頁配對？ / Release this tab?", ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties(), link = p.getProperty("tab_" + tab.getSheetId());
    if (link) releasePair_(p, link);
  }
  finally { lock.releaseLock(); }
}

function showFVTTMenu() {
  SpreadsheetApp.getUi().createMenu("FVTT").addItem("配對金鑰 / Pairing key", "setupFVTT")
    .addItem("解除本分頁配對 / Release tab", "resetFVTTTab").addToUi();
}

function releasePair_(props, link) {
  const all = props.getProperties();
  Object.keys(all).filter(k => k.startsWith("tab_") && all[k] === link).forEach(k => props.deleteProperty(k));
  props.deleteProperty("quick_" + link);
}

function reject_(code) { throw Object.assign(new Error(code), {publicCode: code}); }
function json_(object) { return ContentService.createTextOutput(JSON.stringify(object)).setMimeType(ContentService.MimeType.JSON); }
function validAddress_(a) { return typeof a === "string" && /^[A-Z]{1,3}[1-9]\d{0,5}$/.test(a); }
function doPost(e) {
  let lock;
  try {
    const raw = e.postData.contents;
    if (raw.length > 14000) reject_("request");
    const req = JSON.parse(raw), props = PropertiesService.getScriptProperties();
    const key = props.getProperty("key");
    if (!key || key !== req.key) reject_("auth");
    if (req.version !== 1 || typeof req.link !== "string" || !/^[\w-]{24,100}$/.test(req.link)) reject_("request");
    lock = LockService.getScriptLock();
    if (!lock.tryLock(8000)) reject_("busy");
    return json_({ok: true, version: 1, ...handle_(req, props)});
  } catch (err) {
    return json_({ok: false, error: err.publicCode || "bridgeError"});
  } finally { if (lock && lock.hasLock()) lock.releaseLock(); }
}

function handle_(req, props) {
  const bookId = props.getProperty("book");
  if (req.book && req.book !== bookId) reject_("wrongBook");
  const book = SpreadsheetApp.openById(bookId);
  if (req.op === "bind") {
    let sheet;
    if (req.gid != null) sheet = book.getSheets().find(s => s.getSheetId() === req.gid);
    else if (typeof req.title === "string") sheet = book.getSheetByName(req.title);
    if (req.create) {
      if (sheet && props.getProperty("tab_" + sheet.getSheetId()) !== req.link) reject_("exists");
      if (!sheet) {
        if (typeof req.title !== "string" || !req.title.trim() || req.title.length > 100 ||
            !Array.isArray(req.labels) || req.labels.length !== 16 ||
            !req.labels.every(s => typeof s === "string" && s.length <= 120 && !/^[=+@-]/.test(s))) reject_("request");
        sheet = book.insertSheet(req.title);
        props.setProperty("tab_" + sheet.getSheetId(), req.link);
      }
      // A retry after a partial template creation can finish the labels safely.
      if (sheet.getRange("A1").isBlank()) {
        sheet.getRange(1, 1, req.labels.length, 1).setValues(req.labels.map(v => [v]));
        sheet.setFrozenRows(1);
        sheet.setColumnWidth(1, 185);
      }
    }
    if (!sheet) reject_("tabMissing");
    const claim = "tab_" + sheet.getSheetId(), owner = props.getProperty(claim);
    if (owner && owner !== req.link) reject_("claimed");
    if (req.preset) {
      const quick = book.getSheetByName("角色速查表");
      if (!quick || quick.getSheetId() === sheet.getSheetId()) reject_("layout");
      checkLayout_(sheet,quick);
      const quickClaim = "tab_" + quick.getSheetId(), taken = props.getProperty(quickClaim);
      if (taken && taken !== req.link) reject_("claimed");
      props.setProperties({[quickClaim]:req.link, ["quick_" + req.link]:String(quick.getSheetId()), [claim]:req.link});
    } else props.setProperty(claim, req.link);
    return {gid: sheet.getSheetId(), book: bookId, title: sheet.getName()};
  }
  if (!Number.isSafeInteger(req.gid) || props.getProperty("tab_" + req.gid) !== req.link) reject_("unpaired");
  if (req.op === "unbind") { releasePair_(props,req.link); return {}; }
  const sheet = book.getSheets().find(s => s.getSheetId() === req.gid);
  if (!sheet) reject_("tabMissing");
  if (!Array.isArray(req.addresses) || !req.addresses.length || req.addresses.length > 15 ||
      !req.addresses.every(a => validAddress_(a) || req.preset && ["角色速查表!N14","角色速查表!N15"].includes(a)) ||
      new Set(req.addresses).size !== req.addresses.length) reject_("request");
  // Honor merged cells only at the position where Sheets actually stores the value.
  const quickId = props.getProperty("quick_" + req.link);
  if (Boolean(quickId) !== !!req.preset) reject_("request");
  const quick = req.preset && book.getSheets().find(s => String(s.getSheetId()) === quickId);
  if (req.preset && (!quick || props.getProperty("tab_" + quickId) !== req.link)) reject_("unpaired");
  const data = req.preset ? realmCells_(sheet, quick, req.addresses) : {cells:readCells_(sheet,req.addresses),offsets:{}};
  const cells = data.cells;
  if (req.op === "read") return {cells: cells};
  if (req.op !== "write" || !Array.isArray(req.writes) || req.writes.length > 15) reject_("request");
  const unique = new Set();
  for (const w of req.writes) {
    if (!w || !req.addresses.includes(w.address) || unique.has(w.address) ||
        !(Number.isSafeInteger(w.value) && w.value >= 0 || typeof w.value === "string" && w.value.length <= 256 && w.value.trim())) reject_("request");
    unique.add(w.address);
    const before = cells[w.address];
    if (before.formula || before.value !== w.expected) reject_("changed");
  }
  for (const w of req.writes) {
    const remote = w.address.startsWith("角色速查表!");
    const range = (remote ? quick : sheet).getRange(remote ? w.address.split("!")[1] : w.address);
    if (typeof w.value === "string") range.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(w.value).build());
    else range.setValue(w.value - (data.offsets[w.address] || 0));
  }
  SpreadsheetApp.flush();
  return {};
}

function checkLayout_(card, quick) {
  if (card.getRange("A4").getValue() !== "角色名稱" || card.getRange("I11").getValue() !== "加值" ||
      card.getRange("B12").getValue() !== "力量" || card.getRange("B17").getValue() !== "魅力" ||
      quick.getRange("K14").getValue() !== "臨時生命" || quick.getRange("K15").getValue() !== "目前生命") reject_("layout");
}

function realmCells_(card, quick, addresses) {
  checkLayout_(card,quick);
  const bonus = ["I12","I13","I14","I15","I16","I17"];
  const cardCells = readCells_(card, ["B3","AX12",...bonus,...bonus.map(a => a.replace("I","F"))]);
  const quickCells = readCells_(quick,["N14","N15"]);
  const cells = {"B3":cardCells.B3,"AX12":{value:cardCells.AX12.value,formula:true},
    "角色速查表!N14":quickCells.N14,"角色速查表!N15":quickCells.N15};
  const offsets = {};
  for (const a of bonus) {
    const initial = cardCells[a.replace("I","F")].value, extra = cardCells[a];
    if (!Number.isSafeInteger(initial) || !(extra.value === "" || Number.isSafeInteger(extra.value))) {
      cells[a] = {value:null,formula:true};
    } else {
      offsets[a] = initial;
      cells[a] = {value:initial + (extra.value || 0),formula:extra.formula};
    }
  }
  if (!addresses.every(a => Object.hasOwnProperty.call(cells,a))) reject_("request");
  return {cells:cells, offsets:offsets};
}

function readCells_(sheet, addresses) {
  const points = addresses.map(address => {
    const m = /^([A-Z]+)(\d+)$/.exec(address);
    const col = Array.from(m[1]).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
    return {address: address, row: Number(m[2]), col: col};
  });
  const rows = points.map(p => p.row), cols = points.map(p => p.col);
  if (Math.max(...rows) > sheet.getMaxRows() || Math.max(...cols) > sheet.getMaxColumns()) reject_("outOfGrid");
  const top = Math.min(...rows), left = Math.min(...cols);
  const h = Math.max(...rows) - top + 1, w = Math.max(...cols) - left + 1;
  if (h * w > 4000) return Object.assign({}, ...addresses.map(a => readCells_(sheet, [a])));
  const block = sheet.getRange(top, left, h, w);
  const values = block.getValues(), formulas = block.getFormulas();
  const merges = block.getMergedRanges().map(r => [r.getRow(), r.getColumn(), r.getLastRow(), r.getLastColumn()]);
  const result = {};
  points.forEach(p => {
    if (merges.some(([r, c, endR, endC]) => p.row >= r && p.row <= endR && p.col >= c && p.col <= endC &&
        (p.row !== r || p.col !== c))) reject_("merged");
    const value = values[p.row-top][p.col-left];
    result[p.address] = {value: value instanceof Date ? value.toISOString() : value, formula: !!formulas[p.row-top][p.col-left]};
  });
  return result;
}
