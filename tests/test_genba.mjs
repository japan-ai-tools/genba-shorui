// node tests/test_genba.mjs — 正しい例・壊れた入力・大きな入力
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const G = require("../genba.js");
const J = require("../jpinvoice_core.js");
let n = 0;
function t(name, fn) { fn(); n++; }
const ISSUER = { name: "見本 田中内装", registration_number: "T9000000000000" };

t("メモの行を品目に読む", () => {
  const r = G.parseLine("クロス張替え 12.5㎡ @1,200");
  assert.deepEqual(r.item, { description: "クロス張替え", qty100: 1250, unit: "㎡", unit_price: 1200, rate: 10, reduced: false });
  assert.equal(G.parseLine("解体 1式 3万円").item.unit_price, 30000);
  assert.equal(G.parseLine("養生 2日 × 8000").item.qty100, 200);
  assert.equal(G.parseLine("ボード ２０枚 ＠８５０").item.unit_price, 850);   // 全角
  assert.equal(G.parseLine("下地 3 m2 単価 2000").item.unit, "㎡");
  const tea = G.parseLine("お茶 2本 @150 ※").item;
  assert.equal(tea.rate, 8); assert.equal(tea.reduced, true);
});
t("値段が読めない行は品目にしない(値段を作らない)", () => {
  assert.ok(G.parseLine("雨で午後は室内作業").note);
  assert.ok(G.parseLine("クロス 12㎡").note);           // 単価なし
  assert.ok(G.parseLine("クロス 0㎡ @1200").note);      // 数量0
  assert.equal(G.parseLine("   "), null);
});
t("小数の数量は円未満を切り捨てる", () => {
  assert.equal(G.lineAmount({ description: "x", qty100: 1233, unit_price: 333 }), 4105); // 12.33*333=4105.89
  assert.equal(G.qtyText(1250), "12.5"); assert.equal(G.qtyText(1205), "12.05"); assert.equal(G.qtyText(300), "3");
});
t("正しい例: 日報→見積→請求書が流れ、検査を通る", () => {
  const out = G.fromMemo({ site: "見本 山田様邸", date: "2026-11-16", memo: "クロス張替え 12.5㎡ @1200\n養生 1式 8000円\n雨で午前は搬入\nお茶 2本 @150 ※", workers: [{ name: "田中", hours: "7.5" }] }, ISSUER, { buyer: "見本 山田 太郎 様" });
  assert.equal(out.report.notes[0], "雨で午前は搬入");
  assert.equal(out.report.workers[0].hours100, 750);
  assert.deepEqual(out.estimate.totals, [{ rate: 10, amount: 23000, tax: 2300 }, { rate: 8, amount: 300, tax: 24 }]);
  assert.equal(out.invoice.grand_total, 25624);
  assert.equal(out.invoice.check.ok, true, JSON.stringify(out.invoice.check.errors));
  assert.equal(out.invoice.check.warnings.length, 0);
  assert.equal(out.estimate.items.length, out.invoice.invoice.items.length);   // 打ち直しなし
});
t("税は税率ごとの合計に1回だけ丸める(品目ごとに丸めない)", () => {
  const memo = "a 1式 @105\nb 1式 @105\nc 1式 @105";   // 品目ごとの切捨て 10+10+10=30、合計315の切捨て=31
  const out = G.fromMemo({ site: "s", date: "2026-11-16", memo }, ISSUER, { buyer: "b" });
  assert.equal(out.estimate.totals[0].tax, 31);
  assert.equal(J.checkInvoice(out.invoice.invoice, null, "issue").ok, true);
  const half = G.fromMemo({ site: "s", date: "2026-11-16", memo }, ISSUER, { buyer: "b", rounding: "ceil" });
  assert.equal(half.estimate.totals[0].tax, 32);
});
t("壊れた入力は日本語のエラー", () => {
  assert.throws(() => G.makeReport({ site: "", date: "2026-11-16" }), /現場名/);
  assert.throws(() => G.makeReport({ site: "s", date: "2026-02-30" }), /暦にある日/);
  assert.throws(() => G.makeReport({ site: "s", date: "16/11/2026" }), /日付/);
  assert.throws(() => G.makeReport({ site: "s", date: "2026-11-16", workers: [{ name: "田中", hours: "25" }] }), /0〜24/);
  assert.throws(() => G.makeReport({ site: "s", date: "2026-11-16", workers: [{ name: "", hours: "8" }] }), /名前/);
  assert.throws(() => G.makeEstimate(G.makeReport({ site: "s", date: "2026-11-16", memo: "片付け" })), /品目がありません/);
  assert.throws(() => G.lineAmount({ description: "x", qty100: 100000000, unit_price: 100000000 }), /大きすぎ/);
});
t("請求書の記載漏れは検査が名前で返す", () => {
  const out = G.fromMemo({ site: "s", date: "2026-11-16", memo: "a 1式 @1000" }, { name: "", registration_number: "123" }, {});
  const codes = out.invoice.check.errors.map((e) => e.code);
  assert.ok(codes.includes("E_ISSUER_NAME_MISSING"));
  assert.ok(codes.includes("E_REGNO_FORMAT"));
  assert.ok(codes.includes("E_BUYER_MISSING"));
  assert.equal(out.invoice.check.ok, false);
});
t("大きな入力: 300件までは作れて、301件は止める", () => {
  const lines = Array.from({ length: 300 }, (_, i) => `品目${i} 1.5㎡ @${1000 + i}`).join("\n");
  const out = G.fromMemo({ site: "s", date: "2026-11-16", memo: lines }, ISSUER, { buyer: "b" });
  assert.equal(out.estimate.items.length, 300);
  assert.equal(out.invoice.check.ok, true);
  assert.throws(() => G.parseMemo(lines + "\n追加 1式 @1"), /多すぎ/);
  assert.equal(G.parseMemo("x".repeat(200000)).items.length, 0);   // 長い1行でも固まらない
});
t("見積の内訳: 区分の札と人工を読む", () => {
  assert.equal(G.parseLine("[材料] クロス 12.5㎡ @600").item.category, "材料費");
  assert.equal(G.parseLine("【労務】 クロス張り 1人工 @25000").item.category, "労務費");
  assert.equal(G.parseLine("大工 2人工 @28000").item.category, "労務費");            // 人工は労務費
  assert.equal(G.parseLine("法定福利費相当額 1式 @3800 [法定福利]").item.category, "法定福利費");
  assert.equal(G.parseLine("[安全] 安全帯 1式 @2000").item.description, "安全帯");   // 札は品名に残さない
  assert.equal(G.parseLine("クロス 1㎡ @600").item.category, undefined);
  assert.ok(G.parseLine("[労務] 片付け").note);                                     // 値段なしは品目にしない
});
t("見積の内訳: 区分ごとの合計とお知らせ", () => {
  const memo = "[材料] クロス 12.5㎡ @600\n[労務] クロス張り 1人工 @25000\n[法定福利] 法定福利費相当額 1式 @3800\n解体 1式 3万円";
  const out = G.fromMemo({ site: "s", date: "2026-11-16", memo }, ISSUER, { buyer: "b" });
  assert.deepEqual(out.estimate.breakdown, [{ category: "材料費", amount: 7500 }, { category: "労務費", amount: 25000 }, { category: "法定福利費", amount: 3800 }, { category: "その他", amount: 30000 }]);
  assert.equal(out.estimate.breakdown.reduce((s, b) => s + b.amount, 0), out.estimate.totals.reduce((s, t) => s + t.amount, 0));
  assert.deepEqual(out.estimate.notices.map((x) => x.code), ["I_LABOR_DAY_RATE", "I_PUBLIC_FIVE_ITEMS"]);   // 人工の行の単価の比べ方と、5項目の残り
  assert.equal(out.invoice.check.ok, true);
  const noLabor = G.fromMemo({ site: "s", date: "2026-11-16", memo: "クロス 1㎡ @600" }, ISSUER, { buyer: "b" });
  assert.deepEqual(noLabor.estimate.notices.map((x) => x.code), ["I_LABOR_NOT_SHOWN"]);
  const noWelfare = G.fromMemo({ site: "s", date: "2026-11-16", memo: "大工 1人工 @28000" }, ISSUER, { buyer: "b" });
  assert.deepEqual(noWelfare.estimate.notices.map((x) => x.code), ["I_WELFARE_NOT_SHOWN", "I_LABOR_DAY_RATE"]);
});
t("1人工あたりの単価: 設計労務単価と比べるときの注意(判断はしない)", () => {
  const out = G.fromMemo({ site: "s", date: "2026-11-17", memo: "大工 2人工 @28000\n[労務] 手元 1人工 @18000\n[法定福利] 法定福利費相当額 1式 @5000" }, ISSUER, { buyer: "b" });
  const m = out.estimate.notices.find((x) => x.code === "I_LABOR_DAY_RATE");
  assert.ok(m.message_ja.includes("大工 28,000円"), m.message_ja);
  assert.ok(m.message_ja.includes("手元 18,000円"));
  assert.ok(m.message_ja.includes("必要経費"));
  assert.ok(!/安い|高い|下回|違反/.test(m.message_ja));                         // 金額の妥当さは言わない
  const noDay = G.fromMemo({ site: "s", date: "2026-11-17", memo: "[労務] 片付け 1式 @9000\n[法定福利] 法定福利 1式 @1000" }, ISSUER, { buyer: "b" });
  assert.deepEqual(noDay.estimate.notices.map((x) => x.code), ["I_PUBLIC_FIVE_ITEMS"]);   // 人工の行がなければ単価の注意は出さない
  const many = Array.from({ length: 8 }, (_, i) => `職人${i} 1人工 @2000${i}`).join("\n");
  const big = G.fromMemo({ site: "s", date: "2026-11-17", memo: many + "\n[法定福利] 法定福利 1式 @1000" }, ISSUER, { buyer: "b" });
  assert.ok(big.estimate.notices[0].message_ja.includes("ほか3行"));             // 長くしすぎない
});
t("0.6.1 公共工事の見積内訳書の5項目: 労務費と法定福利費を分けた人にだけ、残りを知らせる(止めない)", () => {
  const part = G.fromMemo({ site: "s", date: "2026-11-25", memo: "[材料] クロス 1㎡ @600\n[労務] 片付け 1式 @9000\n[法定福利] 法定福利 1式 @1000" }, ISSUER, { buyer: "b" });
  const m = part.estimate.notices.find((x) => x.code === "I_PUBLIC_FIVE_ITEMS");
  assert.ok(m.message_ja.includes("無い項目: 安全衛生経費・建退共掛金"), m.message_ja);
  assert.ok(m.message_ja.includes("福島県") && m.message_ja.includes("計上不可"));
  assert.ok(m.message_ja.includes("和歌山県") && m.message_ja.includes("「0」") && m.message_ja.includes("証紙"));   // 0.6.2: 書き方は出す先しだい・建退共は計上しない場合あり
  assert.ok(!/違反|安い|高い/.test(m.message_ja));                                // 判断はしない
  const all = G.fromMemo({ site: "s", date: "2026-11-25", memo: "[材料] クロス 1㎡ @600\n[労務] 片付け 1式 @9000\n[法定福利] 法定福利 1式 @1000\n[安全] 安全帯 1式 @2000\n[建退共] 掛金 1式 @500" }, ISSUER, { buyer: "b" });
  assert.equal(all.estimate.notices.length, 0);                                   // 5項目そろえば出さない
  const plain = G.fromMemo({ site: "s", date: "2026-11-25", memo: "クロス 1㎡ @600" }, ISSUER, { buyer: "b" });
  assert.ok(!plain.estimate.notices.some((x) => x.code === "I_PUBLIC_FIVE_ITEMS"));   // 内訳を使わない人には出さない
});
t("0.7.0 書いていない5項目を 0円・計上不可で表に並べる(合計は変えない・既定は出さない)", () => {
  const memo = "[材料] クロス 1㎡ @600\n[労務] 片付け 1式 @9000\n[法定福利] 法定福利 1式 @1000";
  const base = G.fromMemo({ site: "s", date: "2026-12-05", memo }, ISSUER, { buyer: "b" });
  assert.equal(base.estimate.five_items, "");
  assert.deepEqual(base.estimate.breakdown.map((b) => b.category), ["材料費", "労務費", "法定福利費"]);   // 既定は今までどおり
  const zero = G.fromMemo({ site: "s", date: "2026-12-05", memo }, ISSUER, { buyer: "b", five_items: "zero" });
  assert.deepEqual(zero.estimate.breakdown.map((b) => [b.category, G.breakdownText(b)]),
    [["材料費", "600円"], ["労務費", "9,000円"], ["法定福利費", "1,000円"], ["安全衛生経費", "0円"], ["建退共掛金", "0円"]]);
  assert.equal(zero.invoice.grand_total, base.invoice.grand_total);                  // 合計は変えない
  const codes = zero.estimate.notices.map((x) => x.code);
  assert.ok(codes.includes("I_FIVE_ITEMS_FILLED") && !codes.includes("I_PUBLIC_FIVE_ITEMS"));
  const fm = zero.estimate.notices.find((x) => x.code === "I_FIVE_ITEMS_FILLED").message_ja;
  assert.ok(fm.includes("安全衛生経費・建退共掛金") && fm.includes("「0円」") && fm.includes("証紙") && !/違反|安い|高い/.test(fm));
  const fuka = G.fromMemo({ site: "s", date: "2026-12-05", memo }, ISSUER, { buyer: "b", five_items: "fuka" });
  assert.deepEqual(fuka.estimate.breakdown.slice(3).map((b) => G.breakdownText(b)), ["計上不可", "計上不可"]);
  const d = G.docData(fuka, {}, "estimate");                                          // Excel のひな形・紙の用紙の欄
  assert.deepEqual([d.fields.労務費, d.fields.材料費, d.fields.法定福利費, d.fields.安全衛生経費, d.fields.建退共掛金], [9000, 600, 1000, "計上不可", "計上不可"]);
  assert.deepEqual(G.docData(zero, {}, "estimate").fields.建退共掛金, 0);
  assert.equal(G.docData(base, {}, "estimate").fields.安全衛生経費, "");               // 選んでいない時は空
  assert.ok(G.normalizePaper({ fields: [{ key: "労務費", x: 10, y: 10 }] }).fields.length === 1);   // 紙の用紙にも置ける
  const odd = G.fromMemo({ site: "s", date: "2026-12-05", memo }, ISSUER, { buyer: "b", five_items: "<script>" });
  assert.equal(odd.estimate.five_items, "");                                          // 知らない値は「出さない」
  const plain = G.fromMemo({ site: "s", date: "2026-12-05", memo: "クロス 1㎡ @600" }, ISSUER, { buyer: "b", five_items: "fuka" });
  assert.equal(plain.estimate.breakdown.length, 6);                                   // その他+5項目
  assert.ok(plain.estimate.notices.some((x) => x.code === "I_FIVE_ITEMS_FILLED"));
});
t("0.4.0 画面: はじめて開くと見本が入り、1回押すと3つの書類ができる(簡単な偽の画面で動かす)", () => {
  const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
  const page = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "index.html"), "utf8");
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  scripts.forEach((s) => new Function(s));                                          // 文法の誤りがない
  const els = {}, store = {};
  const el = (id) => els[id] || (els[id] = { id, value: "", innerHTML: "", textContent: "", files: [], h: {},
    addEventListener(ev, fn) { this.h[ev] = fn; }, appendChild() {}, scrollIntoView() { this.scrolled = true; } });
  const ctx = { document: { getElementById: el, body: { className: "" }, createElement: () => ({}) },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    navigator: {}, location: { protocol: "file:" }, confirm: () => { throw new Error("はじめての時は確かめを出さない"); } };
  ctx.window = ctx; vm.createContext(ctx);
  scripts.forEach((s) => vm.runInContext(s, ctx));
  assert.match(el("site").value, /^見本/);                                            // 見本が最初から入る
  assert.ok(store["genba-shorui:draft:v1"]);
  el("try-make").h.click();
  const docs = el("docs").innerHTML;
  for (const w of ["作業日報", "御見積書", "請求書", "記載事項はそろっています", "data-png='invoice'"]) assert.ok(docs.includes(w), w);
  assert.equal(el("msg").innerHTML, "");
  assert.ok(el("docs").scrolled);
});

t("0.5.0 話した文を行に分ける: 1続きの文 → 品目と作業の記録", () => {
  const m = G.fromSpeech("クロス張り替え12.5平米単価1200円次養生一式8000円次雨で午前は搬入だけ");
  assert.equal(m, "クロス張り替え 12.5㎡ @1200\n養生 1式 8000円\n雨で午前は搬入だけ");
  const p = G.parseMemo(m);
  assert.equal(p.items.length, 2); assert.deepEqual(p.notes, ["雨で午前は搬入だけ"]);
  assert.equal(p.items[0].qty100, 1250); assert.equal(p.items[1].unit_price, 8000);
});
t("0.5.0 話した文: 内訳の札・小数の「点」・人工・かける・軽減", () => {
  assert.equal(G.fromSpeech("材料、クロス12点5平米単価600円。労務、クロス張り一人工単価25000円"), "[材料] クロス 12.5㎡ @600\n[労務] クロス張り 1人工 @25000");
  assert.equal(G.fromSpeech("養生2日かける8000"), "養生 2日 × 8000");
  const tea = G.parseLine(G.fromSpeech("お茶2本単価150円軽減")).item;
  assert.equal(tea.rate, 8); assert.equal(tea.unit_price, 150);
  assert.equal(G.parseLine(G.fromSpeech("石膏ボード9.5mm20枚単価850円")).item.description, "石膏ボード9.5mm");
});
t("0.5.0 話した文: 名前の漢数字・「次回」・3万円は壊さない", () => {
  assert.equal(G.fromSpeech("一宮の現場は雨。解体1式3万円"), "一宮の現場は雨\n解体 1式 3万円");
  assert.equal(G.fromSpeech("次回の打ち合わせは月曜"), "次回の打ち合わせは月曜");
  assert.equal(G.kanjiToInt("二万五千"), 25000); assert.equal(G.kanjiToInt("千二百"), 1200); assert.equal(G.kanjiToInt("一宮"), null);
  assert.equal(G.fromSpeech("単価千二百円でクロス"), "@1200でクロス");   // 読めない形は品目にならない(値段を作らない)
  assert.ok(G.parseLine(G.fromSpeech("単価千二百円でクロス")).note);
  assert.equal(G.fromSpeech(""), "");
  assert.throws(() => G.fromSpeech("あ".repeat(20001)), /長すぎ/);
  const big = G.fromSpeech("クロス1平米単価100円次".repeat(250));   // 大きな入力でも固まらない
  assert.equal(big.split("\n").length, 250);
});

// ---------------- 0.6.0 ----------------
const X = require("../xlsx_fill.js");
const zlib = require("node:zlib");
async function ta(name, fn) { try { await fn(); } catch (e) { e.message = name + ": " + e.message; throw e; } n++; }
const NSM = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", NSR = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
// 試験の中でひな形を作る(共有文字列と inlineStr の両方・結合・数式・印刷範囲)
function testTemplate(opts = {}) {
  const ss = ["{{書類名}}", "{{お客様}}", "現場: {{現場名}}", "{{品名}}", "{{数量}}", "{{単位}}", "{{単価}}", "{{金額}}", "合計", "{{請求金額}}", "備考", "No"];
  const s = (i) => `t="s"><v>${i}</v>`;
  const item = `<row r="5" ht="20" customHeight="1"><c r="A5" s="2" t="inlineStr"><is><t>{{No}}</t></is></c><c r="B5" s="2" ${s(3)}</c><c r="C5" s="2"/><c r="D5" s="3" ${s(4)}</c><c r="E5" s="2" ${s(5)}</c><c r="F5" s="3" ${s(6)}</c><c r="G5" s="3" ${s(7)}</c><c r="H5" s="3"><f>D5*F5</f><v>0</v></c></row>`;
  const slots = (opts.slots || 0) ? Array.from({ length: opts.slots }, (_, i) => `<row r="${6 + i}" ht="20" customHeight="1"><c r="A${6 + i}" s="2"/><c r="B${6 + i}" s="2"/><c r="C${6 + i}" s="2"/><c r="D${6 + i}" s="3"/><c r="E${6 + i}" s="2"/><c r="F${6 + i}" s="3"/><c r="G${6 + i}" s="3"/><c r="H${6 + i}" s="3"/></row>`).join("") : "";
  const L = 5 + (opts.slots || 0), sumRow = L + 2;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${NSM}" xmlns:r="${NSR}"><dimension ref="A1:H${sumRow + 1}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><cols><col min="2" max="3" width="20" customWidth="1"/></cols><sheetData>` +
    `<row r="1"><c r="A1" s="1" ${s(0)}</c></row><row r="2"><c r="A2" ${s(1)}</c><c r="E2" t="inlineStr"><is><t>{{日付}}</t></is></c></row><row r="3"><c r="A3" ${s(2)}</c></row>` +
    `<row r="4"><c r="A4" ${s(11)}</c></row>` + item + slots +
    `<row r="${sumRow}"><c r="F${sumRow}" ${s(8)}</c><c r="G${sumRow}"><f>SUM(G5:G${L})</f><v>0</v></c><c r="H${sumRow}" ${s(9)}</c></row>` +
    `<row r="${sumRow + 1}"><c r="A${sumRow + 1}" ${s(10)}</c><c r="B${sumRow + 1}" t="inlineStr"><is><t>{{備考}}</t></is></c></row></sheetData>` +
    `<mergeCells count="4"><mergeCell ref="A1:H1"/><mergeCell ref="B5:C5"/><mergeCell ref="F${sumRow}:G${sumRow}"/><mergeCell ref="B${sumRow + 1}:H${sumRow + 1}"/></mergeCells>` +
    `<conditionalFormatting sqref="G5:G${L}"><cfRule type="cellIs" dxfId="0" priority="1" operator="lessThan"><formula>0</formula></cfRule></conditionalFormatting>` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>${opts.table ? '<tableParts count="1"><tablePart r:id="rId9"/></tableParts>' : ""}</worksheet>`;
  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="${NSM}" count="${ss.length}" uniqueCount="${ss.length}">` + ss.map((x) => `<si><t>${x}</t></si>`).join("") + "</sst>";
  const wb = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${NSM}" xmlns:r="${NSR}"><sheets><sheet name="請求" sheetId="1" r:id="rId1"/><sheet name="控え" sheetId="2" r:id="rId4"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">'請求'!$A$1:$H$${sumRow + 1}</definedName></definedNames><calcPr calcId="191029"/></workbook>`;
  const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${NSM}"><sheetData><row r="1"><c r="A1"><f>'請求'!H${sumRow}</f><v>0</v></c><c r="B1"><f>請求!G${sumRow}</f></c></row></sheetData></worksheet>`;
  const rel = (id, type, target) => `<Relationship Id="${id}" Type="${NSR}/${type}" Target="${target}"/>`;
  const rels = (b) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${b}</Relationships>`;
  const ov = (p, t) => `<Override PartName="${p}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`;
  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
    ov("/xl/workbook.xml", "sheet.main") + ov("/xl/worksheets/sheet1.xml", "worksheet") + ov("/xl/worksheets/sheet2.xml", "worksheet") + ov("/xl/sharedStrings.xml", "sharedStrings") + ov("/xl/calcChain.xml", "calcChain") + "</Types>";
  return [
    { name: "[Content_Types].xml", data: ct },
    { name: "_rels/.rels", data: rels(rel("rId1", "officeDocument", "xl/workbook.xml")) },
    { name: "xl/workbook.xml", data: wb },
    { name: "xl/_rels/workbook.xml.rels", data: rels(rel("rId1", "worksheet", "worksheets/sheet1.xml") + rel("rId4", "worksheet", "worksheets/sheet2.xml") + rel("rId2", "sharedStrings", "sharedStrings.xml") + rel("rId3", "calcChain", "calcChain.xml")) },
    { name: "xl/worksheets/sheet1.xml", data: sheet },
    { name: "xl/worksheets/sheet2.xml", data: sheet2 },
    { name: "xl/sharedStrings.xml", data: sst },
    { name: "xl/calcChain.xml", data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<calcChain xmlns="${NSM}"><c r="G${sumRow}" i="1"/></calcChain>` },
  ];
}
// ZIP を自前の読み方とは別に(node:zlib で)開いて、CRC32 と大きさを確かめる
function checkZip(buf) {
  const b = Buffer.from(buf), eocd = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd > 0, "終わりの印");
  const count = b.readUInt16LE(eocd + 10); let p = b.readUInt32LE(eocd + 16); const out = {};
  for (let i = 0; i < count; i++) {
    assert.equal(b.readUInt32LE(p), 0x02014b50);
    const method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16), cs = b.readUInt32LE(p + 20), us = b.readUInt32LE(p + 24);
    const nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42), name = b.subarray(p + 46, p + 46 + nl).toString("utf8");
    assert.equal(b.readUInt32LE(off), 0x04034b50);
    assert.equal(b.readUInt32LE(off + 14), crc, name + " の局所ヘッダの CRC");
    const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), raw = b.subarray(start, start + cs);
    const data = method === 8 ? zlib.inflateRawSync(raw) : method === 0 ? raw : assert.fail("method " + method);
    assert.equal(data.length, us, name + " の大きさ");
    assert.equal(zlib.crc32 ? zlib.crc32(data) : X.crc32(data), crc, name + " の CRC32");
    out[name] = data.toString("utf8");
    p += 46 + nl + xl + cl;
  }
  return out;
}
const ITEMS = [
  { No: 1, 品名: "クロス張替え(寝室)", 数量: 12.5, 単位: "㎡", 単価: 1200, 金額: 15000 },
  { No: 2, 品名: "既存クロス撤去 & <養生>", 数量: 12.5, 単位: "㎡", 単価: 300, 金額: 3750 },
  { No: 3, 品名: "養生", 数量: 1, 単位: "式", 単価: 8000, 金額: 8000 },
  { No: 4, 品名: "差し入れのお茶 ※", 数量: 2, 単位: "本", 単価: 150, 金額: 300 },
];
const FIELDS = { 書類名: "請求書", お客様: "見本 山田 太郎 様", 現場名: "見本 山田様邸 2階", 日付: "2026年11月16日", 請求金額: 29674, 備考: "月末締め・翌月末払い" };

await ta("0.6.0 CRC32 の検査値は標準どおり", async () => {
  assert.equal(X.crc32(new TextEncoder().encode("123456789")), 0xCBF43926);
  assert.equal(X.crc32(new Uint8Array(0)), 0);
});
await ta("0.6.0 ひな形: 往復(値・品目の行を下へ増やす・結合・数式・印刷範囲・日本語・CRC)", async () => {
  const tplBytes = await X.zip(testTemplate());
  checkZip(tplBytes);
  const sc = await X.scan(tplBytes);
  assert.ok(sc.hasItemRow);
  for (const k of ["書類名", "お客様", "現場名", "日付", "品名", "金額", "請求金額", "No"]) assert.ok(sc.names.includes(k), k);
  const r = await X.fill(tplBytes, { fields: FIELDS, items: ITEMS });
  const parts = checkZip(r.bytes);
  assert.ok(!("xl/calcChain.xml" in parts), "古い計算の順番は捨てる");
  assert.ok(!parts["[Content_Types].xml"].includes("calcChain"));
  assert.ok(!parts["xl/_rels/workbook.xml.rels"].includes("calcChain"));
  assert.deepEqual(r.itemRows, [{ sheet: "請求", items: 4, written: 4, slots: 0, inserted: 3 }]);
  assert.deepEqual(r.warnings, []);
  const b = await X.readBook(r.bytes), sh = b.sheets[0], c = sh.cells;
  assert.equal(c.A1.v, "請求書"); assert.equal(c.A1.s, "1");                         // 書式(s)はそのまま
  assert.equal(c.A2.v, "見本 山田 太郎 様"); assert.equal(c.E2.v, "2026年11月16日");   // inlineStr の差し込み
  assert.equal(c.A3.v, "現場: 見本 山田様邸 2階");                                   // 文の中の差し込み
  assert.equal(c.A4.v, "No");                                                           // 差し込みでない文字は触らない
  for (let i = 0; i < 4; i++) {
    const r0 = 5 + i, it = ITEMS[i];
    assert.equal(c["A" + r0].v, it.No); assert.equal(c["B" + r0].v, it.品名); assert.equal(c["D" + r0].v, it.数量);
    assert.equal(c["E" + r0].v, it.単位); assert.equal(c["F" + r0].v, it.単価); assert.equal(c["G" + r0].v, it.金額);
    assert.equal(typeof c["G" + r0].v, "number");                                        // 金額は数のセル
    assert.equal(c["D" + r0].s, "3"); assert.equal(c["B" + r0].s, "2");                  // 罫線などの書式を写す
    assert.equal(c["H" + r0].f, `D${r0}*F${r0}`);                                        // 行の数式は行に合わせる
  }
  assert.ok(sh.xml.includes('<row r="8" ht="20" customHeight="1"'), "行の高さも写す");
  assert.ok(sh.xml.includes("既存クロス撤去 &amp; &lt;養生&gt;"));                       // XML の特別な文字
  assert.equal(c.G10.f, "SUM(G5:G8)");                                                   // 合計の範囲が品目の行まで伸びる
  assert.equal(c.G10.v, undefined);                                                       // 古い計算結果は消す
  assert.equal(c.H10.v, 29674); assert.equal(c.F10.v, "合計"); assert.equal(c.B11.v, "月末締め・翌月末払い");
  assert.deepEqual(sh.merges.sort(), ["A1:H1", "B11:H11", "B5:C5", "B6:C6", "B7:C7", "B8:C8", "F10:G10"].sort());
  assert.equal(sh.dimension, "A1:H11");
  assert.ok(sh.xml.includes('sqref="G5:G8"'), "条件付き書式も伸ばす");
  assert.ok(b.workbook.includes("'請求'!$A$1:$H$11"), "印刷範囲");
  assert.ok(b.workbook.includes('fullCalcOnLoad="1"'));
  const s2 = b.sheets[1].cells;
  assert.equal(s2.A1.f, "'請求'!H10"); assert.equal(s2.B1.f, "請求!G10");                // ほかのシートからの参照もずらす
});
await ta("0.6.0 ひな形: 無圧縮で書いても読める・空の行があれば増やさない", async () => {
  const tplBytes = await X.zip(testTemplate({ slots: 4 }), { deflate: false });
  const parts = checkZip(tplBytes);
  assert.ok(parts["xl/workbook.xml"].includes("請求"));
  const r = await X.fill(tplBytes, { fields: FIELDS, items: ITEMS.slice(0, 2) });
  assert.deepEqual(r.itemRows, [{ sheet: "請求", items: 2, written: 2, slots: 4, inserted: 0 }]);
  const c = (await X.readBook(r.bytes)).sheets[0].cells;
  assert.equal(c.B6.v, ITEMS[1].品名); assert.equal(c.B7.v, undefined); assert.equal(c.G11.f, "SUM(G5:G9)");
});
await ta("0.6.0 ひな形: 安全に行を増やせない時はその場に入れて知らせる", async () => {
  const r = await X.fill(await X.zip(testTemplate({ table: true })), { fields: FIELDS, items: ITEMS });
  assert.equal(r.itemRows[0].written, 1); assert.equal(r.itemRows[0].inserted, 0);
  const w = r.warnings.find((x) => x.code === "W_ITEM_ROWS_SHORT");
  assert.ok(w && w.message_ja.includes("テーブル") && w.message_ja.includes("3 件は入っていません"), JSON.stringify(r.warnings));
  const c = (await X.readBook(r.bytes)).sheets[0].cells;
  assert.equal(c.B5.v, ITEMS[0].品名); assert.equal(c.H7.v, 29674);                    // 下の行はずらさない
});
await ta("0.6.0 ひな形: 壊れたファイル・知らない差し込みは日本語で", async () => {
  await assert.rejects(X.scan(new TextEncoder().encode("これは Excel ではない")), /xlsx/);
  const bad = Buffer.from(await X.zip(testTemplate(), { deflate: false }));
  const at = bad.indexOf("<sheetData>");
  assert.ok(at > 0);
  bad[at + 3] ^= 0x01;                          // 中身を1バイト壊す → 検査値(CRC32)が合わない
  await assert.rejects(X.fill(new Uint8Array(bad), { fields: {}, items: [] }), (e) => e.ja === true && /壊れて/.test(e.message));
  const r = await X.fill(await X.zip(testTemplate()), { fields: { 書類名: "x" }, items: [] });
  assert.ok(r.warnings.some((w) => w.code === "W_UNKNOWN_PLACEHOLDER" && w.message_ja.includes("{{お客様}}")));
});
await ta("0.6.0 見本のひな形: 画面のデータを入れると知らない差し込みが残らない", async () => {
  const sample = await X.buildSample();
  const sc = await X.scan(sample);
  assert.deepEqual(X.invoiceMissing(sc.names, [10, 8]), []);                            // 見本は記載事項6つがそろう
  const out = G.fromMemo({ site: "見本 山田様邸", date: "2026-11-16", memo: "クロス張替え 12.5㎡ @1200\nお茶 2本 @150 ※", workers: [{ name: "田中", hours: "8" }] }, ISSUER, { buyer: "見本 山田 太郎" });
  const data = G.docData(out, { address: "岡山県 見本町1-2", phone: "000-0000-0000", bank: "見本銀行 普通 0000000" }, "invoice");
  const r = await X.fill(sample, data);
  assert.deepEqual(r.warnings, []);
  const c = (await X.readBook(r.bytes)).sheets[0].cells;
  assert.equal(c.A1.v, "請求書"); assert.equal(c.C8.v, out.invoice.grand_total); assert.equal(c.C11.v, 12.5); assert.equal(c.B12.v, "お茶 ※");
  assert.equal(c.F15.v, 15000); assert.equal(c.F17.v, 300); assert.equal(c.F18.v, 24); assert.equal(c.B21.v, "見本銀行 普通 0000000");
});
t("0.6.0 請求書の差し込みが足りない時のお知らせ(記載事項6つ)", () => {
  const all = ["自分の名前", "登録番号", "日付", "品名", "10%対象", "消費税10%", "お客様"];
  assert.deepEqual(X.invoiceMissing(all, [10]), []);
  const m = X.invoiceMissing(["品名", "日付", "10%対象"], [10, 8]);
  assert.deepEqual(m.map((x) => x.no), [1, 3, 4, 5, 6]);
  assert.deepEqual(m.find((x) => x.no === 3).missing, ["税率|軽減の注記"]);            // 軽減税率の対象である旨
  const txt = X.invoiceMissingText(m);
  for (const w of ["{{登録番号}}", "{{8%対象}}", "{{消費税8%}}", "{{お客様}}", "{{税率}} または {{軽減の注記}}", "日報・見積"]) assert.ok(txt.includes(w), w);
  assert.equal(X.invoiceMissingText([]), "");
  assert.deepEqual(X.invoiceMissing(all.concat("軽減の注記"), [10, 8]).map((x) => x.no), [4, 5]);
});
t("0.6.0 自社の設定: 書き出しの形と読み込み", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const json = G.exportSettings({ name: "見本 田中内装", regno: "T9000000000000", address: "岡山県 見本町", phone: "000", bank: "見本銀行", footer: "ありがとうございます", logo: png, seal: png, accent: "#AA3300", columns: ["金額", "品名", "数量"] },
    { paper: "B5", fields: [{ key: "お客様", x: 20, y: 30 }] }, new Date("2026-11-23T00:00:00Z"));
  const o = JSON.parse(json);
  assert.deepEqual(Object.keys(o), ["app", "type", "format", "version", "exported_at", "settings", "paper"]);
  assert.equal(o.app, "genba-shorui"); assert.equal(o.type, "settings"); assert.equal(o.format, 1); assert.equal(o.version, G.VERSION);
  assert.equal(o.exported_at, "2026-11-23T00:00:00.000Z");
  assert.deepEqual(Object.keys(o.settings).sort(), ["accent", "address", "bank", "columns", "doc_no", "footer", "logo", "name", "pay_terms", "phone", "reg_end", "regno", "seal"]);
  assert.equal(o.settings.accent, "#aa3300");
  assert.deepEqual(o.settings.columns, ["金額", "品名", "数量", "税率"]);                // 外せない列は足す
  assert.equal(o.paper.paper, "B5");
  const back = G.importSettings(json);
  assert.deepEqual(back.settings, o.settings); assert.deepEqual(back.paper, o.paper); assert.deepEqual(back.notes, []);
  assert.throws(() => G.importSettings("{}"), /設定のファイルではありません/);
  assert.throws(() => G.importSettings("not json"), /JSON/);
  assert.throws(() => G.importSettings(JSON.stringify({ app: "genba-shorui", type: "settings", format: 2 })), /新しい版/);
  const evil = G.importSettings(JSON.stringify({ app: "genba-shorui", type: "settings", format: 1, settings: { logo: "javascript:alert(1)", seal: "data:image/svg+xml;base64,PHN2Zz4=", accent: "red;}", name: "x".repeat(500) } }));
  assert.equal(evil.settings.logo, ""); assert.equal(evil.settings.seal, ""); assert.equal(evil.settings.accent, "#1f5fa8");
  assert.equal(evil.settings.name.length, 100); assert.equal(evil.notes.length, 2);
  assert.deepEqual(G.normalizeSettings(null), G.defaultSettings());
});
t("0.6.0 紙の用紙の配置: 保存の形・範囲・印字の位置", () => {
  const raw = { paper: "A4", kind: "invoice", dx: -1.5, dy: 2, font: 11, pitch: 8, rows: 3, fields: [{ key: "お客様", x: 25, y: 40 }, { key: "品名", x: 20, y: 100 }, { key: "金額", x: 190, y: 100, size: 9 }, { key: "8%対象", x: 150, y: 200 }, { key: "知らない", x: 1, y: 1 }, { key: "請求金額", x: 999, y: -5 }] };
  const p = G.normalizePaper(raw);
  assert.equal(p.fields.length, 5);                                                       // 知らない欄は捨てる
  assert.deepEqual(p.fields[4], { key: "請求金額", x: 210, y: 0 });                       // 用紙の中に収める
  assert.deepEqual(G.normalizePaper(JSON.parse(G.serializePaper(p))), p);                 // 往復しても同じ
  assert.deepEqual(G.normalizePaper("壊れた"), G.defaultPaper());
  assert.equal(G.normalizePaper({ paper: "A3", dx: 99 }).paper, "A4");
  assert.equal(G.normalizePaper({ dx: 99 }).dx, 30);
  const out = G.fromMemo({ site: "s", date: "2026-11-16", memo: "a 1式 @1000\nb 2本 @500\nc 1式 @100\nd 1式 @100" }, ISSUER, { buyer: "山田" });
  const res = G.paperTexts(p, G.docData(out, {}, "invoice"));
  assert.deepEqual(res.paper, G.PAPERS.A4);
  const buyer = res.texts.find((x) => x.key === "お客様");
  assert.deepEqual([buyer.text, buyer.x, buyer.y, buyer.size], ["山田 様", 23.5, 42, 11]);  // ずれの補正込み
  const names = res.texts.filter((x) => x.key === "品名");
  assert.deepEqual(names.map((x) => [x.text, x.y]), [["a", 102], ["b", 110], ["c", 118]]); // 行の間隔ずつ下へ・3行まで
  const amt = res.texts.filter((x) => x.key === "金額");
  assert.deepEqual(amt.map((x) => [x.text, x.align, x.size]), [["1,000", "right", 9], ["1,000", "right", 9], ["100", "right", 9]]);
  assert.ok(!res.texts.some((x) => x.key === "8%対象"));                                 // 軽減の品目がない時は 0 を印字しない
  assert.ok(res.warnings[0].includes("1 件は印字されません"));
  assert.equal(res.texts.find((x) => x.key === "請求金額").text, "2,420");
});
t("0.6.0 書類の値: 日付・お客様・税率ごとの合計", () => {
  const out = G.fromMemo({ site: "s", date: "2026-11-05", weather: "晴れ", memo: "a 1式 @1000\nお茶 2本 @150 ※\n雨", workers: [{ name: "田中", hours: "7.5" }] }, ISSUER, { buyer: "山田 御中" });
  const d = G.docData(out, { bank: "見本銀行", footer: "ありがとう" }, "estimate");
  assert.equal(d.fields.書類名, "御見積書"); assert.equal(d.fields.日付, "2026年11月5日"); assert.equal(d.fields.お客様, "山田 御中");
  assert.equal(d.fields.振込先, "");                                                      // 振込先は請求書だけ
  assert.equal(d.fields.有効期限, "発行から30日"); assert.equal(d.fields.作業した人, "田中 7.5時間"); assert.equal(d.fields.作業の記録, "雨");
  assert.deepEqual([d.fields["10%対象"], d.fields["消費税10%"], d.fields["8%対象"], d.fields["消費税8%"], d.fields.合計, d.fields.請求金額], [1000, 100, 300, 24, 1300, 1424]);
  assert.deepEqual(d.items[1], { No: 2, 品名: "お茶 ※", 数量: 2, 単位: "本", 単価: 150, 金額: 300, 税率: "8%(軽減)", 区分: "その他" });
  assert.equal(G.docData(out, { bank: "見本銀行" }, "invoice").fields.振込先, "見本銀行");
});

t("0.6.0 先に出た軽い版の会社の書式(genba-shorui:company:v1)を引き継ぐ", () => {
  const s = G.migrateCompany({ address: "東京都千代田区1-1", phone: "03-1234-5678", bank: "〇〇銀行 本店 普通 1234567", note: "いつもありがとうございます", color: "green", logo: "data:image/png;base64,iVBORw0KGgo=", seal: "javascript:alert(1)" });
  assert.equal(s.address, "東京都千代田区1-1");
  assert.equal(s.footer, "いつもありがとうございます");
  assert.equal(s.accent, "#2e7d4f");
  assert.equal(s.logo, "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(s.seal, "");                                  // 画像でない物は捨てる
  assert.equal(s.name, "");
  assert.deepEqual(G.migrateCompany(null).accent, "#1f5fa8");
});
t("0.8.0 率で書く行: 労務費・材料費・小計の合計 × 率(円未満切り捨て・計算の元を品名に残す)", () => {
  const m = G.parseMemo("クロス張替え 12.5㎡ @1,200\n大工 3人工 @25000\n[材料] ボード 20枚 @850\n法定福利費相当額 労務費の15.5%\n安全衛生経費 小計の2%\n[建退共] 掛金 労務費×1.25%\n資材の経費 材料費の3%");
  const by = Object.fromEntries(m.items.map((it) => [it.category || "その他", it]));
  assert.equal(by["法定福利費"].unit_price, 11625);                         // 75,000 × 15.5%
  assert.equal(by["法定福利費"].description, "法定福利費相当額(労務費 75,000円 × 15.5%)");
  assert.equal(by["安全衛生経費"].unit_price, 2140);                        // 小計 15,000+75,000+17,000=107,000 × 2%(率の行は足さない)
  assert.equal(by["建退共掛金"].unit_price, 937);                           // 75,000 × 1.25% = 937.5 → 切り捨て
  const zai = m.items.find((it) => it.description.startsWith("資材の経費"));
  assert.equal(zai.unit_price, 510); assert.equal(zai.category, undefined); // 区分の語がなければ「その他」(勝手に区分しない)
  assert.equal(by["法定福利費"].qty100, 100); assert.equal(by["法定福利費"].unit, "式");
  assert.deepEqual(by["法定福利費"].pct, { base: "労務費", bp: 1550, base_amount: 75000 });
});
t("0.8.0 率で書く行: 元がない・0%・100%超は品目にしない(値段を作らない)・話した言い方も読む", () => {
  const m = G.parseMemo("クロス張替え 10㎡ @1000\n法定福利費相当額 労務費の15%\n諸経費 小計の0%\n諸経費 小計の150%\n端数 小計の0.01%");
  assert.equal(m.items.length, 2);                                          // クロスと 0.01%(10,000 × 0.01% = 1円)
  assert.equal(m.items[1].unit_price, 1);
  assert.ok(m.notes.some((x) => x.includes("元になる労務費の品目がない")));
  assert.ok(m.notes.includes("諸経費 小計の0%") && m.notes.includes("諸経費 小計の150%"));
  const sp = G.parseMemo(G.fromSpeech("大工2人工単価25000円次法定福利費相当額労務費の15.5パーセント"));
  assert.equal(sp.items.length, 2); assert.equal(sp.items[1].unit_price, 7750); assert.equal(sp.items[1].category, "法定福利費");
  const red = G.parseMemo("弁当 2個 @500 ※\n容器代 小計の10% ※").items[1];
  assert.equal(red.rate, 8); assert.equal(red.unit_price, 100);
});
t("0.8.0 率の行は見積・内訳・請求書の検査までそのまま流れる", () => {
  const out = G.fromMemo({ site: "s", date: "2026-12-06", memo: "大工 3人工 @25000\n法定福利費相当額 労務費の15.5%" }, ISSUER, { buyer: "山田 様" });
  assert.deepEqual(out.estimate.breakdown, [{ category: "労務費", amount: 75000 }, { category: "法定福利費", amount: 11625 }]);
  assert.ok(!out.estimate.notices.some((n) => n.code === "I_WELFARE_NOT_SHOWN"));
  assert.equal(out.invoice.grand_total, Math.floor(86625 * 1.1));
  assert.equal(out.invoice.check.ok, true);
  const w = G.fromMemo({ site: "s", date: "2026-12-06", memo: "大工 1人工 @25000" }, ISSUER, {}).estimate.notices.find((n) => n.code === "I_WELFARE_NOT_SHOWN");
  assert.ok(w.message_ja.includes("労務費の○%"));
});
t("0.9.0 値引きの行: マイナスの1式の品目・書き方いろいろ・読めない値引きは足さない", () => {
  const one = (l) => G.parseLine(l).item;
  assert.equal(one("出精値引き -3,000円").unit_price, -3000);
  assert.equal(one("値引き ▲1万").unit_price, -10000);
  assert.equal(one("端数値引き 1式 500円").unit_price, -500);
  assert.equal(one("割引 マイナス5000円").unit_price, -5000);
  assert.equal(one("値引き 2個 @500").unit_price, -1000);                 // 数量 × 単価を引く
  assert.equal(one("値引き 2個 @500").description, "値引き");
  const r = one("出精値引き 1,000 ※");
  assert.equal(r.rate, 8); assert.equal(r.category, "値引き"); assert.equal(r.discount, true); assert.equal(r.unit, "式");
  for (const l of ["値引き 一部", "値引き 0円", "値引き 2個 @", "割引 小計の5%"]) assert.ok(G.parseLine(l).note, l);   // 足す品目にはならない
  const sp = G.parseMemo(G.fromSpeech("クロス張り替え10平米単価1200円次出精値引きマイナス2000円"));
  assert.equal(sp.items.length, 2); assert.equal(sp.items[1].unit_price, -2000);
});
t("0.9.0 値引きは同じ税率の合計から引き、税は値引き後に1回だけ・率の元には入れない・大きすぎる値引きは品目にしない", () => {
  const out = G.fromMemo({ site: "s", date: "2026-12-07", memo: "クロス張替え 10㎡ @1200\n大工 1人工 @25000\n弁当 2個 @500 ※\n出精値引き -2,000円\n値引き 100円 ※\n諸経費 小計の10%" }, ISSUER, { buyer: "佐藤 様" });
  const e = out.estimate;
  assert.deepEqual(e.totals.map((x) => [x.rate, x.amount, x.tax]), [[10, 38800, 3880], [8, 900, 72]]);   // 12,000+25,000+3,800-2,000 / 1,000-100
  assert.equal(e.items.find((it) => it.description.startsWith("諸経費")).unit_price, 3800);              // 小計 38,000(値引きを入れない)× 10%
  assert.deepEqual(e.breakdown.find((b) => b.category === "値引き"), { category: "値引き", amount: -2100 });
  assert.equal(G.breakdownText(e.breakdown.find((b) => b.category === "値引き")), "-2,100円");
  assert.equal(out.invoice.grand_total, 38800 + 3880 + 900 + 72);
  assert.equal(out.invoice.check.ok, true);
  assert.ok(out.invoice.invoice.items.some((it) => it.description === "出精値引き" && it.amount === -2000));
  const big = G.parseMemo("クロス 1㎡ @1000\n値引き 5000円\n弁当 1個 @500 ※\n値引き 100円");
  assert.equal(big.items.length, 2);
  assert.ok(big.notes.some((x) => x.includes("値引き 5,000円") && x.includes("より大きい")));
  assert.equal(G.parseMemo("値引き 100円 ※\n弁当 1個 @500").items.length, 1);                         // 8%の品目がない値引きは引かない
});
t("0.10.0 着手金・前受金などの受け取り済みの行は品目にしない(請求に足されない)・書き方いろいろ・読めない行は記録へ", () => {
  const paid = (l) => G.parseLine(l).paid;
  assert.deepEqual(paid("着手金 1式 100000円"), { description: "着手金", amount: 100000 });   // 前の版はこれが品目として請求に足されていた
  assert.equal(G.parseLine("着手金 1式 100000円").item, undefined);
  assert.deepEqual(paid("着手金 10万円 受領済み"), { description: "着手金", amount: 100000 });
  assert.deepEqual(paid("着手金 10万円(受領済み)"), { description: "着手金", amount: 100000 });
  assert.deepEqual(paid("前受金 50,000円"), { description: "前受金", amount: 50000 });
  assert.deepEqual(paid("前払い金 2万円 入金済み"), { description: "前払い金", amount: 20000 });
  assert.deepEqual(paid("内金 30000"), { description: "内金", amount: 30000 });
  assert.deepEqual(paid("既入金 ▲20,000円"), { description: "既入金", amount: 20000 });
  for (const l of ["着手金", "着手金 11/20 10万円", "前受金 0円", "内金 一部"]) assert.ok(G.parseLine(l).note, l);   // 金額が1つに決まらない行は作業の記録へ
  assert.equal(G.parseLine("室内金物 3個 @500").item.unit_price, 500);                  // 「内金」を含むが品目のまま
  assert.equal(G.parseLine("手前金具 2個 @300").item.unit_price, 300);
  const m = G.parseMemo("クロス張替え 10㎡ @1200\n着手金 5,000円\n雨で午後中止");
  assert.equal(m.items.length, 1); assert.deepEqual(m.payments, [{ description: "着手金", amount: 5000 }]); assert.deepEqual(m.notes, ["雨で午後中止"]);
  const sp = G.parseMemo(G.fromSpeech("クロス張り替え10平米単価1200円次着手金5000円"));
  assert.equal(sp.items.length, 1); assert.equal(sp.payments[0].amount, 5000);
});

t("0.10.0 請求書は税込の合計から受け取り済みを引く・消費税は変えない・見積は変えずに知らせる・合計より大きい時は引かない", () => {
  const out = G.fromMemo({ site: "s", date: "2026-12-08", memo: "クロス張替え 20㎡ @1200\n解体 1式 3万円\n弁当 2個 @500 ※\n着手金 1式 20000円\n内金 5000円 受領済" }, ISSUER, { buyer: "佐藤 様" });
  const e = out.estimate, iv = out.invoice;
  assert.deepEqual(e.totals.map((x) => [x.rate, x.amount, x.tax]), [[10, 54000, 5400], [8, 1000, 80]]);   // 受け取り済みは税の計算に入れない
  assert.equal(iv.grand_total, 60480);
  assert.equal(iv.paid_total, 25000); assert.equal(iv.balance_due, 35480); assert.deepEqual(iv.payment_notes, []);
  assert.ok(e.notices.some((n) => n.code === "I_PAYMENT_ON_INVOICE" && n.message_ja.includes("着手金 20,000円")));
  assert.equal(out.report.payments.length, 2);
  assert.equal(iv.check.ok, true);
  assert.ok(!iv.invoice.items.some((it) => /着手金|内金/.test(it.description)));
  const inv = G.docData(out, {}, "invoice"), est = G.docData(out, {}, "estimate");
  assert.deepEqual([inv.fields.税込合計, inv.fields.既入金, inv.fields.請求金額], [60480, 25000, 35480]);
  assert.deepEqual([est.fields.税込合計, est.fields.既入金, est.fields.請求金額], [60480, "", 60480]);   // 見積は全額のまま
  assert.ok(G.PAPER_FIELD_KEYS.includes("既入金") && G.PAPER_FIELD_KEYS.includes("税込合計"));
  const big = G.fromMemo({ site: "s", date: "2026-12-08", memo: "クロス 1㎡ @1000\n着手金 10万円" }, ISSUER, {});
  assert.equal(big.invoice.paid_total, 0); assert.equal(big.invoice.balance_due, 1100);
  assert.ok(big.invoice.payment_notes[0].includes("より大きい"));
  const none = G.fromMemo({ site: "s", date: "2026-12-08", memo: "クロス 1㎡ @1000" }, ISSUER, {});
  assert.equal(none.invoice.balance_due, none.invoice.grand_total); assert.equal(G.docData(none, {}, "invoice").fields.既入金, "");
});
t("0.11.0 お支払いの条件からお支払期限を暦で出す(月末・うるう年・年をまたぐ・日数)", () => {
  assert.equal(G.dueDate("2026-12-08", "eom:1"), "2027-01-31");
  assert.equal(G.dueDate("2027-01-15", "eom:1"), "2027-02-28");
  assert.equal(G.dueDate("2027-12-31", "eom:2"), "2028-02-29");
  assert.equal(G.dueDate("2026-11-30", "eom:0"), "2026-11-30");
  assert.equal(G.dueDate("2026-12-08", "nm:10"), "2027-01-10");
  assert.equal(G.dueDate("2026-12-20", "days:14"), "2027-01-03");
  assert.equal(G.dueDate("2027-02-20", "days:10"), "2027-03-02");
  assert.equal(G.termsLabel("eom:1"), "月末締め翌月末払い"); assert.equal(G.termsLabel("days:30"), "請求日から30日以内");
  ["", "eom:3", "nm:0", "nm:31", "days:0", "days:121", "x:1", "eom:1;", null, undefined].forEach((r) => { assert.equal(G.parseTerms(r), null); assert.equal(G.dueDate("2026-12-08", r), ""); });
  assert.equal(G.dueDate("2026-13-01", "eom:1"), "");
  G.TERMS.forEach((r) => assert.ok(r === "" || G.parseTerms(r)));
});
t("0.11.0 請求書にお支払期限・設定に保存・書き出し・差し込み(見積・日報には入れない)", () => {
  const memo = { site: "s", date: "2026-12-08", memo: "クロス張替え 20㎡ @1200\n着手金 5000円" };
  const out = G.fromMemo(memo, ISSUER, { buyer: "佐藤", pay_terms: "eom:1" });
  assert.equal(out.invoice.due_date, "2027-01-31"); assert.equal(out.invoice.pay_terms_label, "月末締め翌月末払い");
  assert.equal(out.invoice.check.ok, true); assert.equal(out.invoice.balance_due, 21400);
  const f = G.docData(out, {}, "invoice").fields;
  assert.equal(f.支払期限, "2027年1月31日"); assert.equal(f.支払条件, "月末締め翌月末払い");
  assert.equal(G.docData(out, {}, "estimate").fields.支払期限, ""); assert.equal(G.docData(out, {}, "report").fields.支払条件, "");
  const none = G.fromMemo(memo, ISSUER, { pay_terms: "bad" });
  assert.equal(none.invoice.due_date, ""); assert.equal(G.docData(none, {}, "invoice").fields.支払期限, "");
  assert.equal(G.normalizeSettings({ pay_terms: "nm:25" }).pay_terms, "nm:25");
  assert.equal(G.normalizeSettings({ pay_terms: "nm:99" }).pay_terms, "");
  assert.equal(G.defaultSettings().pay_terms, "");
  assert.equal(G.importSettings(G.exportSettings({ pay_terms: "days:30" }, null)).settings.pay_terms, "days:30");
  assert.ok(G.PAPER_FIELD_KEYS.includes("支払期限") && G.PAPER_FIELD_KEYS.includes("支払条件"));
});
t("0.11.0 書類の差し込みの名前はすべて Excel のひな形の「知っている名前」にある(前の版は {{税込合計}} などを知らない名前と表示していた)", () => {
  const X = require("../xlsx_fill.js");
  const out = G.fromMemo({ site: "s", date: "2026-12-08", memo: "クロス 1㎡ @1000" }, ISSUER, {});
  Object.keys(G.docData(out, {}, "invoice").fields).forEach((k) => assert.ok(X.FIELD_KEYS.includes(k), k));
});
t("0.12.0 収入印紙の目安(印紙税 第17号の1文書・国税庁 No.7105 の表どおり)", () => {
  assert.deepEqual(G.stampDuty(49999), { needed: false, amount: 0, known: true });
  assert.equal(G.stampDuty(50000).amount, 200); assert.equal(G.stampDuty(1000000).amount, 200);
  assert.equal(G.stampDuty(1000001).amount, 400); assert.equal(G.stampDuty(2000000).amount, 400);
  assert.equal(G.stampDuty(2000001).amount, 600); assert.equal(G.stampDuty(3000001).amount, 1000);
  assert.equal(G.stampDuty(5000001).amount, 2000); assert.equal(G.stampDuty(10000000).amount, 2000);
  const big = G.stampDuty(10000001); assert.equal(big.needed, true); assert.equal(big.known, false); assert.equal(big.amount, null);   // 表を持たない額は作らない
  assert.equal(G.stampDuty(NaN).needed, false); assert.equal(G.stampDuty(-1).needed, false);
});
t("0.12.0 領収書: 請求の金額をそのまま流す・登録番号があれば税抜の額で印紙を見る(No.7124)", () => {
  // 税抜 50,000円 + 消費税 5,000円 = 55,000円。登録番号あり → 記載金額は税抜 50,000円 → 200円
  const out = G.fromMemo({ site: "山田様邸", date: "2026-12-09", memo: "クロス張替え 50㎡ @1000" }, ISSUER, { buyer: "山田" });
  const rc = out.receipt;
  assert.equal(rc.kind, "receipt"); assert.equal(rc.amount, 55000); assert.equal(rc.amount, out.invoice.grand_total);
  assert.equal(rc.date, "2026-12-09"); assert.equal(rc.proviso, "山田様邸 工事代金として");
  assert.equal(rc.tax_shown, true); assert.equal(rc.stamp_base, 50000); assert.equal(rc.stamp.amount, 200);
  assert.deepEqual(rc.by_rate, [{ rate: 10, amount: 50000, tax: 5000 }]);
  // 税抜 45,000円(税込 49,500円)→ 5万円未満で印紙なし
  const small = G.fromMemo({ site: "s", date: "2026-12-09", memo: "クロス 45㎡ @1000" }, ISSUER, {}).receipt;
  assert.equal(small.stamp.needed, false); assert.ok(small.notes.some((m) => m.includes("5万円未満")));
  // 税抜 46,000円・税込 50,600円: 登録番号なし(免税事業者)は税込で見る → 200円
  const noReg = G.fromMemo({ site: "s", date: "2026-12-09", memo: "クロス 46㎡ @1000" }, { name: "田中", registration_number: "" }, {}).receipt;
  assert.equal(noReg.tax_shown, false); assert.equal(noReg.stamp_base, 50600); assert.equal(noReg.stamp.amount, 200);
  assert.ok(noReg.notes.some((m) => m.includes("No.7124")));
  const reg = G.fromMemo({ site: "s", date: "2026-12-09", memo: "クロス 46㎡ @1000" }, ISSUER, {}).receipt;
  assert.equal(reg.stamp.needed, false);                                                // 同じ額でも登録番号があり税を分けて書けば税抜 46,000円
});
t("0.12.0 領収書: 着手金を差し引いた残り・日付と但し書き・壊れた入力", () => {
  const out = G.fromMemo({ site: "s", date: "2026-12-09", memo: "クロス張替え 100㎡ @1200\n着手金 30000円" }, ISSUER, { receipt_date: "2026-12-20", proviso: "内装工事代金として" });
  const rc = out.receipt;
  assert.equal(rc.amount, out.invoice.balance_due); assert.equal(rc.amount, 132000 - 30000);
  assert.deepEqual(rc.by_rate, []); assert.equal(rc.tax_shown, false);                  // 残りは税率ごとに分けられないので書かない
  assert.equal(rc.stamp_base, 102000); assert.equal(rc.stamp.amount, 200);
  assert.equal(rc.date, "2026-12-20"); assert.equal(rc.proviso, "内装工事代金として");
  assert.ok(rc.notes.some((m) => m.includes("差し引いた残り")));
  assert.throws(() => G.fromMemo({ site: "s", date: "2026-12-09", memo: "a 1式 @1000" }, ISSUER, { receipt_date: "2026-02-30" }), /領収書の日付/);
  const long = G.fromMemo({ site: "s", date: "2026-12-09", memo: "a 1式 @1000" }, ISSUER, { proviso: "あ".repeat(200) }).receipt;
  assert.equal(long.proviso.length, 60);
  const huge = G.fromMemo({ site: "s", date: "2026-12-09", memo: "大規模改修 1式 @20000000" }, ISSUER, {}).receipt;
  assert.equal(huge.stamp.known, false); assert.ok(huge.notes.some((m) => m.includes("No.7141")));
});
t("0.12.0 領収書の差し込み(Excel・紙)。請求書・見積には入れない。知らない名前にならない", () => {
  const X = require("../xlsx_fill.js");
  const out = G.fromMemo({ site: "山田様邸", date: "2026-12-09", memo: "クロス張替え 50㎡ @1000" }, ISSUER, { buyer: "山田", receipt_date: "2026-12-15" });
  const f = G.docData(out, {}, "receipt").fields;
  assert.equal(f.書類名, "領収書"); assert.equal(f.領収金額, 55000); assert.equal(f.但し書き, "但し 山田様邸 工事代金として");
  assert.equal(f.印紙税, 200); assert.equal(f.日付, "2026年12月15日"); assert.equal(f["10%対象"], 50000);
  ["invoice", "estimate", "report"].forEach((k) => { const g = G.docData(out, {}, k).fields; assert.equal(g.領収金額, ""); assert.equal(g.印紙税, ""); });
  Object.keys(f).forEach((k) => assert.ok(X.FIELD_KEYS.includes(k), k));
  assert.equal(G.normalizePaper({ kind: "receipt" }).kind, "receipt");
  const part = G.fromMemo({ site: "s", date: "2026-12-09", memo: "クロス 100㎡ @1200\n着手金 30000円" }, ISSUER, {});
  assert.equal(G.docData(part, {}, "receipt").fields["10%対象"], "");                  // 残りの領収書に税率ごとの欄は入れない
  const pt = G.paperTexts({ kind: "receipt", fields: [{ key: "領収金額", x: 100, y: 50 }, { key: "印紙税", x: 10, y: 10 }] }, G.docData(out, {}, "receipt"));
  assert.equal(pt.texts[0].text, "55,000"); assert.equal(pt.texts[0].align, "right");
});
t("0.13.0 書類番号: 年月ごと・年ごとに 001 から。同じ下書きで作り直しても変わらない・次の現場で進む", () => {
  const d = { estimate: "2026-12-10", invoice: "2026-12-10", receipt: "2027-01-05" };
  let r = G.assignDocNos(null, "ym", d);
  assert.deepEqual(r.numbers, { estimate: "2026-12-001", invoice: "2026-12-001", receipt: "2027-01-001" });   // 領収書は受け取った日の年月
  const again = G.assignDocNos(r.state, "ym", { estimate: "2026-12-10", invoice: "2026-12-11", receipt: "2027-01-05" });
  assert.deepEqual(again.numbers, r.numbers);                                            // 誤字を直して作り直しても番号は飛ばない
  let st = G.resetDocNos(again.state);                                                   // 「入力を消す」= 次の現場
  assert.deepEqual(st.current, {}); assert.equal(st.counters["invoice:2026-12"], 1);
  r = G.assignDocNos(st, "ym", { estimate: "2026-12-20", invoice: "2026-12-20" });
  assert.equal(r.numbers.invoice, "2026-12-002"); assert.equal(r.numbers.estimate, "2026-12-002"); assert.equal(r.numbers.receipt, undefined);
  r = G.assignDocNos(G.resetDocNos(r.state), "ym", { invoice: "2027-01-08" });
  assert.equal(r.numbers.invoice, "2027-01-001");                                        // 月が変わると 001 から
  const y = G.assignDocNos(G.resetDocNos(r.state), "y", { invoice: "2026-12-31" });
  assert.equal(y.numbers.invoice, "2026-0001");                                          // 年ごとは4桁
  const off = G.assignDocNos(y.state, "", d);
  assert.deepEqual(off.numbers, {}); assert.deepEqual(off.state.current, {});            // 付けない
  assert.equal(G.formatDocNo("ym", "2026-13-01x", 1), ""); assert.equal(G.formatDocNo("ym", "2026-12-01", 0), "");
});
t("0.13.0 書類番号: 付け方を変えると付け直す・壊れた保存は捨てる・続きの番号から始める", () => {
  const r1 = G.assignDocNos(null, "ym", { invoice: "2026-12-10" });
  const r2 = G.assignDocNos(r1.state, "y", { invoice: "2026-12-10" });
  assert.equal(r2.numbers.invoice, "2026-0001");                                         // 年月ごと→年ごとに変えた時は付け直す
  const bad = G.normalizeDocNoState('{"mode":"constructor","counters":{"invoice:2026-12":"x","evil":5,"receipt:2026":-1,"estimate:2026-12":7},"current":{"invoice":"<b>","estimate":"A-1","report":"r"}}');
  assert.equal(bad.mode, ""); assert.deepEqual(bad.counters, { "estimate:2026-12": 7 }); assert.deepEqual(bad.current, { estimate: "A-1" });
  assert.deepEqual(G.normalizeDocNoState("壊れた"), { format: 1, mode: "", counters: {}, current: {} });
  const n = G.setNextDocNo(null, "ym", "invoice", "2026-12-10", "125");
  assert.equal(n.next, "2026-12-125"); assert.deepEqual(n.notes, []);
  assert.equal(G.assignDocNos(n.state, "ym", { invoice: "2026-12-10" }).numbers.invoice, "2026-12-125");
  const down = G.setNextDocNo(G.assignDocNos(n.state, "ym", { invoice: "2026-12-10" }).state, "ym", "invoice", "2026-12-10", 3);
  assert.ok(down.notes[0].includes("重なる"));                                           // 下げると重なることを知らせる(止めない)
  assert.throws(() => G.setNextDocNo(null, "", "invoice", "2026-12-10", 5), /付け方/);
  assert.throws(() => G.setNextDocNo(null, "ym", "report", "2026-12-10", 5), /種類/);
  assert.throws(() => G.setNextDocNo(null, "ym", "invoice", "2026-12-10", "abc"), /次の番号/);
  const full = G.assignDocNos(G.setNextDocNo(null, "ym", "invoice", "2026-12-10", 99999).state, "ym", { invoice: "2026-12-10" });
  assert.equal(full.numbers.invoice, "2026-12-99999");
  const over = G.assignDocNos(G.resetDocNos(full.state), "ym", { invoice: "2026-12-11" });
  assert.equal(over.numbers.invoice, undefined); assert.ok(over.notes[0].includes("上限"));
});
t("0.13.0 書類番号の差し込み {{書類番号}}(見積・請求・領収)。日報には入れない・設定に残る・知らない名前にならない", () => {
  const X = require("../xlsx_fill.js");
  const out = G.fromMemo({ site: "山田様邸", date: "2026-12-10", memo: "クロス張替え 50㎡ @1000" }, ISSUER, { buyer: "山田" });
  assert.equal(G.docData(out, {}, "invoice").fields.書類番号, "");                       // 付けない時は空
  out.doc_nos = G.assignDocNos(null, "ym", { estimate: "2026-12-10", invoice: "2026-12-10", receipt: "2026-12-10" }).numbers;
  assert.equal(G.docData(out, {}, "invoice").fields.書類番号, "2026-12-001");
  assert.equal(G.docData(out, {}, "receipt").fields.書類番号, "2026-12-001");
  assert.equal(G.docData(out, {}, "report").fields.書類番号, "");
  assert.ok(X.FIELD_KEYS.includes("書類番号")); assert.ok(G.PAPER_FIELD_KEYS.includes("書類番号"));
  const pt = G.paperTexts({ kind: "invoice", fields: [{ key: "書類番号", x: 150, y: 20 }] }, G.docData(out, {}, "invoice"));
  assert.equal(pt.texts[0].text, "2026-12-001");
  assert.equal(G.normalizeSettings({ doc_no: "ym" }).doc_no, "ym"); assert.equal(G.normalizeSettings({ doc_no: "toString" }).doc_no, "");
  assert.equal(JSON.parse(G.exportSettings({ doc_no: "y" })).settings.doc_no, "y");
});
t("0.14.0 書類の台帳: 番号を付けた書類だけ載る・同じ番号は上書き・既入金と支払期限", () => {
  const out = G.fromMemo({ site: "山田様邸", date: "2026-12-10", memo: "クロス張替え 50㎡ @1000\n着手金 20000円" }, ISSUER, { buyer: "山田", pay_terms: "eom:1" });
  assert.deepEqual(G.ledgerRowsFrom(out, {}), []);                                        // 番号を付けない時は載せない
  const nums = G.assignDocNos(null, "ym", { estimate: "2026-12-10", invoice: "2026-12-10", receipt: out.receipt.date }).numbers;
  const rows = G.ledgerRowsFrom(out, nums);
  assert.equal(rows.length, 3);
  const inv = rows.find((r) => r.kind === "invoice");
  assert.deepEqual([inv.no, inv.total, inv.paid, inv.amount, inv.due, inv.buyer, inv.site], ["2026-12-001", 55000, 20000, 35000, "2027-01-31", "山田", "山田様邸"]);
  assert.equal(rows.find((r) => r.kind === "estimate").amount, 55000);                   // 見積は税込の合計
  let lg = G.ledgerAdd(null, rows, "2026-12-11 10:50").ledger;
  assert.equal(lg.rows.length, 3);
  const out2 = G.fromMemo({ site: "山田様邸", date: "2026-12-10", memo: "クロス張替え 60㎡ @1000" }, ISSUER, { buyer: "山田" });
  lg = G.ledgerAdd(lg, G.ledgerRowsFrom(out2, nums), "2026-12-11 11:00").ledger;          // 誤字を直して作り直した=同じ番号
  assert.equal(lg.rows.length, 3);
  const inv2 = lg.rows.find((r) => r.kind === "invoice");
  assert.equal(inv2.amount, 66000); assert.equal(inv2.paid, 0); assert.equal(inv2.due, ""); assert.equal(inv2.made, "2026-12-11 11:00");
  const nums2 = G.assignDocNos(G.resetDocNos(G.assignDocNos(null, "ym", { invoice: "2026-12-10" }).state), "ym", { invoice: "2026-12-20" }).numbers;
  lg = G.ledgerAdd(lg, G.ledgerRowsFrom(out2, nums2)).ledger;                              // 次の現場=行が増える
  assert.equal(lg.rows.length, 4);
  const s = G.ledgerSummary(lg);
  assert.deepEqual([s.count, s.estimate, s.invoice, s.receipt, s.invoiced], [4, 1, 2, 1, 132000]);
});
t("0.14.0 書類の台帳の CSV: Excel で開ける(BOM・CRLF)・並び順・期間・式に読まれる文字を止める", () => {
  const lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-002", date: "2026-12-20", buyer: "=HYPERLINK(\"x\")", site: "鈴木, 様邸", total: 11000, paid: 0, amount: 11000, due: "2027-01-31" },
    { kind: "receipt", no: "2026-12-001", date: "2026-12-05", buyer: "+田中", site: "a\nb", total: 5500, paid: 0, amount: 5500 },
    { kind: "estimate", no: "2026-12-001", date: "2026-12-05", buyer: "@佐藤", site: "-", total: 5500, paid: 0, amount: 5500 },
  ], "2026-12-11 10:50").ledger;
  const r = G.ledgerCsv(lg);
  assert.equal(r.count, 3);
  assert.ok(r.csv.startsWith("﻿書類,書類番号,日付,お客様,現場名,合計(税込),既入金,請求・領収の金額,支払期限,入金日,最後に作った日時,もとの請求書番号,領収書番号\r\n"));
  const lines = r.csv.slice(1).trim().split("\r\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[1].startsWith("見積書,2026-12-001,2026-12-05,'@佐藤,'-,5500,,5500,,,"));   // 同じ日は 見積→請求→領収。見積の既入金は空
  assert.ok(lines[2].startsWith("領収書,2026-12-001,2026-12-05,'+田中,a b,5500,0,5500,,"));  // 改行は空白に
  assert.equal(lines[3], "請求書,2026-12-002,2026-12-20,\"'=HYPERLINK(\"\"x\"\")\",\"鈴木, 様邸\",11000,0,11000,2027-01-31,,2026-12-11 10:50,,");
  assert.equal(G.ledgerCsv(lg, { from: "2026-12-10" }).count, 1);
  assert.equal(G.ledgerCsv(lg, { to: "2026-12-05" }).count, 2);
  assert.equal(G.ledgerCsv(lg, { from: "2027-01-01" }).count, 0);
  assert.equal(G.ledgerCsv(lg, { from: "壊れた" }).count, 3);                              // 読めない期間は絞らない
});
t("0.14.0 書類の台帳: 壊れた保存は捨てる・同じ行は1つ・多すぎる時は古い行から外して知らせる", () => {
  const bad = G.normalizeLedger('{"rows":[{"kind":"report","no":"2026-12-001","total":1,"amount":1},{"kind":"invoice","no":"<script>","total":1,"amount":1},{"kind":"invoice","no":"2026-12-001","total":"x","amount":1},{"kind":"invoice","no":"2026-12-001","date":"2026/12/01","total":100,"amount":100,"paid":"y","due":"明日"},{"kind":"invoice","no":"2026-12-001","total":200,"amount":200}]}');
  assert.equal(bad.rows.length, 1);
  assert.deepEqual([bad.rows[0].total, bad.rows[0].paid, bad.rows[0].date, bad.rows[0].due], [100, 0, "", ""]);
  assert.deepEqual(G.normalizeLedger("壊れた"), { format: 1, rows: [] });
  assert.deepEqual(G.normalizeLedger(null), { format: 1, rows: [] });
  const many = [];
  for (let i = 1; i <= G.LEDGER_MAX + 5; i++) many.push({ kind: "invoice", no: "2026-" + String(i).padStart(4, "0"), date: "2026-12-01", total: i, amount: i });
  const r = G.ledgerAdd(null, many);
  assert.equal(r.ledger.rows.length, G.LEDGER_MAX); assert.equal(r.ledger.rows[0].no, "2026-0006");
  assert.ok(r.notes[0].includes("古い 5 件"));
});
t("0.15.0 入金日: 付ける・外す・作り直しても残る・CSV に出る・ありえない日と今日より後は止める", () => {
  let lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, paid: 20000, amount: 35000, due: "2026-12-31" },
    { kind: "estimate", no: "2026-12-001", date: "2026-11-25", buyer: "山田", total: 55000, amount: 55000 },
  ], "2026-12-01 09:00").ledger;
  let r = G.ledgerSetPaid(lg, "２０２６-12-001", "2026-12-20", "2026-12-21");               // 全角の番号も読む
  assert.equal(r.row.paid_on, "2026-12-20"); assert.deepEqual(r.notes, []);
  lg = r.ledger;
  assert.ok(G.ledgerCsv(lg).csv.includes("請求書,2026-12-001,2026-12-01,山田,山田様邸,55000,20000,35000,2026-12-31,2026-12-20,2026-12-01 09:00"));
  // 同じ番号で作り直す(誤字を直した)=入金日は残る。金額が変わった時は知らせる
  const again = G.ledgerAdd(lg, [{ kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", total: 55000, paid: 20000, amount: 35000, due: "2026-12-31" }]);
  assert.equal(again.ledger.rows.find((x) => x.kind === "invoice").paid_on, "2026-12-20"); assert.deepEqual(again.notes, []);
  const changed = G.ledgerAdd(lg, [{ kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", total: 66000, paid: 20000, amount: 46000, due: "2026-12-31" }]);
  assert.equal(changed.ledger.rows.find((x) => x.kind === "invoice").paid_on, "2026-12-20");
  assert.ok(changed.notes[0].includes("35000円から 46000円"));
  // 外す
  r = G.ledgerSetPaid(lg, "2026-12-001", "", "2026-12-21");
  assert.equal(r.row.paid_on, undefined); assert.equal(JSON.parse(JSON.stringify(r.ledger)).rows[0].paid_on, undefined);
  assert.ok(G.ledgerSetPaid(r.ledger, "2026-12-001", "", "2026-12-21").notes[0].includes("付いていません"));
  // 止める・知らせる
  assert.throws(() => G.ledgerSetPaid(lg, "2026-12-009", "2026-12-20", "2026-12-21"), /ありません/);
  assert.throws(() => G.ledgerSetPaid(lg, "2026-11-001", "2026-12-20", "2026-12-21"), /ありません/);   // 見積書だけの番号ではない
  assert.throws(() => G.ledgerSetPaid(lg, "2026-12-001", "2026-02-30", "2026-12-21"), /ある日付/);
  assert.throws(() => G.ledgerSetPaid(lg, "2026-12-001", "2026/12/20", "2026-12-21"), /ある日付/);
  assert.throws(() => G.ledgerSetPaid(lg, "2026-12-001", "2026-12-22", "2026-12-21"), /今日/);
  assert.ok(G.ledgerSetPaid(lg, "2026-12-001", "2026-11-30", "2026-12-21").notes[0].includes("前払い"));
  // 壊れた保存: 見積書の入金日・ありえない日付は捨てる
  const bad = G.normalizeLedger({ rows: [{ kind: "estimate", no: "2026-12-001", total: 1, amount: 1, paid_on: "2026-12-01" }, { kind: "invoice", no: "2026-12-002", total: 1, amount: 1, paid_on: "2026-13-01" }] });
  assert.equal(bad.rows[0].paid_on, undefined); assert.equal(bad.rows[1].paid_on, undefined);
  assert.equal(G.isRealDate("2028-02-29"), true); assert.equal(G.isRealDate("2027-02-29"), false);
});
t("0.15.0 期限を過ぎた未入金を上に出す: 入金日の無い請求書だけ・古い期限から・日数・全額受け取り済みは数えない", () => {
  const lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-11-001", date: "2026-11-01", buyer: "A", total: 11000, amount: 11000, due: "2026-11-30" },
    { kind: "invoice", no: "2026-10-001", date: "2026-10-01", buyer: "B", total: 22000, amount: 22000, due: "2026-10-31" },
    { kind: "invoice", no: "2026-11-002", date: "2026-11-05", buyer: "C", total: 33000, amount: 33000, due: "2026-11-30", paid_on: "2026-11-28" },
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "D", total: 44000, amount: 44000, due: "2026-12-21" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "E", total: 55000, amount: 55000, due: "2027-01-31" },
    { kind: "invoice", no: "2026-12-003", date: "2026-12-03", buyer: "F", total: 6600, amount: 6600, due: "" },
    { kind: "invoice", no: "2026-12-004", date: "2026-12-04", buyer: "G", total: 7700, paid: 7700, amount: 0, due: "2026-12-05" },
    { kind: "receipt", no: "2026-11-001", date: "2026-11-28", buyer: "C", total: 33000, amount: 33000 },
  ]).ledger;
  const d = G.ledgerDues(lg, "2026-12-21");
  assert.deepEqual(d.overdue.map((o) => [o.no, o.days]), [["2026-10-001", 51], ["2026-11-001", 21]]);
  assert.equal(d.overdue_total, 33000);
  assert.deepEqual(d.open.map((o) => o.no), ["2026-12-001", "2026-12-002"]);            // 期限の日は「まだ過ぎていない」
  assert.equal(d.open_total, 99000);
  assert.deepEqual(d.nodue.map((o) => o.no), ["2026-12-003"]); assert.equal(d.nodue_total, 6600);
  const s = G.ledgerSummary(lg);
  assert.deepEqual([s.unpaid, s.unpaid_total], [5, 138600]);
  assert.equal(G.ledgerDues(lg, "2027-02-01").overdue.length, 4);                         // 年をまたいでも暦どおり
  assert.equal(G.ledgerDues(lg, "2027-02-01").overdue[3].days, 1);
  assert.deepEqual(G.ledgerDues(null, "2026-12-21").overdue, []);
  assert.throws(() => G.ledgerDues(lg, "きょう"), /今日/);
});
t("0.16.0 入金のお願いの文: 入金日の無い請求書だけ・番号と金額と期限と振込先・送らない・同じお客様だけまとめる", () => {
  const lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-11-001", date: "2026-11-01", buyer: "山田", site: "山田様邸 浴室", total: 55000, paid: 20000, amount: 35000, due: "2026-11-30" },
    { kind: "invoice", no: "2026-10-001", date: "2026-10-01", buyer: "山田", site: "山田様邸 外壁", total: 22000, amount: 22000, due: "2026-10-31" },
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", total: 11000, amount: 11000, due: "2027-01-31" },
    { kind: "invoice", no: "2026-11-002", date: "2026-11-05", buyer: "鈴木工務店 御中", total: 33000, amount: 33000, due: "2026-11-30" },
    { kind: "invoice", no: "2026-11-003", date: "2026-11-06", buyer: "山田", total: 44000, amount: 44000, due: "2026-11-30", paid_on: "2026-11-28" },
    { kind: "invoice", no: "2026-11-004", date: "2026-11-07", buyer: "山田", total: 7700, paid: 7700, amount: 0, due: "2026-11-30" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "", total: 1100, amount: 1100, due: "" },
  ]).ledger;
  const me = { name: "見本 田中内装", bank: "○○銀行 ○○支店 普通 1234567 タナカ タロウ", phone: "090-0000-0000" };
  const r = G.ledgerReminder(lg, "２０２６-11-001", "2026-12-21", me);                  // 全角の番号も読む
  assert.equal(r.subject, "請求書 2026-11-001 のお支払いのご確認(見本 田中内装)");
  assert.ok(r.text.startsWith("山田 様\n\nいつもお世話になっております。見本 田中内装です。"));
  assert.ok(r.text.includes("お支払期限を過ぎておりましたので、念のためご確認をお願いいたします。"));
  assert.ok(r.text.includes("・請求書番号 2026-11-001(2026年11月1日付) 山田様邸 浴室\n  ご請求金額 35,000円/お支払期限 2026年11月30日"));   // 着手金を引いた今回のご請求金額
  assert.ok(r.text.includes("お振込先: ○○銀行 ○○支店 普通 1234567 タナカ タロウ"));
  assert.ok(r.text.includes("行き違いでお支払いいただいておりましたら、ご容赦ください。"));
  assert.ok(r.text.includes("(電話 090-0000-0000)")); assert.ok(r.text.trimEnd().endsWith("見本 田中内装"));
  assert.ok(!/損害金|法的|訴|督促/.test(r.text));                                         // 強い言い方を入れない
  assert.ok(r.notes[0].includes("このアプリは送りません")); assert.equal(r.overdue, 1); assert.equal(r.total, 35000);
  assert.ok(!r.text.includes("合計"));                                                       // 1件の時は合計の行なし
  // 同じお客様の期限を過ぎた請求書をまとめる(選んだ番号を先に・入金日あり・0円・期限前は入れない)
  const nos = G.overdueNosFor(lg, "2026-11-001", "2026-12-21");
  assert.deepEqual(nos, ["2026-11-001", "2026-10-001"]);
  const m = G.ledgerReminder(lg, nos, "2026-12-21", me);
  assert.deepEqual(m.nos, ["2026-10-001", "2026-11-001"]);                                   // 古い期限から並べる
  assert.ok(m.text.includes("  合計 57,000円")); assert.equal(m.subject, "請求書 2 件 のお支払いのご確認(見本 田中内装)");
  assert.ok(m.text.indexOf("2026-10-001") < m.text.indexOf("2026-11-001"));
  // 期限前だけ・混ざる・期限なし
  const early = G.ledgerReminder(lg, "2026-12-001", "2026-12-21", me);
  assert.ok(early.text.includes("お支払期限が近づいてまいりましたので")); assert.ok(early.notes.some((x) => x.includes("過ぎていません")));
  assert.ok(G.ledgerReminder(lg, ["2026-11-001", "2026-12-001"], "2026-12-21", me).text.includes("お支払期限を過ぎたものがございましたので"));
  // 御中はそのまま・名前と振込先が空なら知らせる
  const corp = G.ledgerReminder(lg, "2026-11-002", "2026-12-21", {});
  assert.ok(corp.text.startsWith("鈴木工務店 御中\n")); assert.ok(!corp.text.includes("お振込先"));
  assert.ok(corp.notes.some((x) => x.includes("自分の名前"))); assert.ok(corp.notes.some((x) => x.includes("振込先が空")));
  assert.equal(corp.subject, "請求書 2026-11-002 のお支払いのご確認");
  // 止める: 入金日あり・0円・無い番号・見積書・お客様が違う・名前なし・空・今日が読めない
  assert.throws(() => G.ledgerReminder(lg, "2026-11-003", "2026-12-21", me), /入金日 2026-11-28/);
  assert.throws(() => G.ledgerReminder(lg, "2026-11-004", "2026-12-21", me), /0円/);
  assert.throws(() => G.ledgerReminder(lg, "2026-11-099", "2026-12-21", me), /ありません/);
  assert.throws(() => G.ledgerReminder(lg, ["2026-11-001", "2026-11-002"], "2026-12-21", me), /別々の文/);
  assert.throws(() => G.ledgerReminder(lg, "2026-12-002", "2026-12-21", me), /お客様の名前/);
  assert.throws(() => G.ledgerReminder(lg, [], "2026-12-21", me), /選んで/);
  assert.throws(() => G.ledgerReminder(lg, "2026-11-001", "きょう", me), /今日/);
  assert.deepEqual(G.overdueNosFor(lg, "2026-11-099", "2026-12-21"), []);
  // 多すぎる時は止める
  const many = G.ledgerAdd(null, Array.from({ length: 21 }, (_, i) => ({ kind: "invoice", no: "2026-0" + String(i + 1).padStart(3, "0"), date: "2026-01-01", buyer: "A", total: 100, amount: 100, due: "2026-01-31" }))).ledger;
  assert.throws(() => G.ledgerReminder(many, G.overdueNosFor(many, "2026-0001", "2026-12-21"), "2026-12-21", me), /20 件まで/);
});
t("0.17.0 入金日を付けた請求書から領収書: 受け取った日=入金日・金額と税率ごとの内訳を流す・番号は台帳の中で数え、作り直しても同じ番号", () => {
  // 下書きから請求書を作り、台帳に残す(税率ごとの合計も台帳に入る)
  const out = G.fromMemo({ site: "見本 山田様邸", date: "2026-12-01", memo: "クロス張替え 30㎡ @1200\n養生 1式 8000円" }, { name: "見本 田中内装", registration_number: "T1234567890123" }, { buyer: "山田 太郎", pay_terms: "月末締め翌月末払い" });
  const rows = G.ledgerRowsFrom(out, { invoice: "2026-12-001" });
  assert.equal(rows.length, 1); assert.deepEqual(rows[0].rates, [{ rate: 10, amount: 44000, tax: 4400 }]);
  let lg = G.ledgerAdd(null, rows, "2026-12-01 10:00").ledger;
  // 入金日の無い請求書は止める
  assert.throws(() => G.ledgerReceipt(lg, "2026-12-001", { doc_no: "ym" }), /入金日が付いていません/);
  lg = G.ledgerSetPaid(lg, "2026-12-001", "2026-12-20", "2026-12-21").ledger;
  const issuer = { name: "見本 田中内装", registration_number: "t1234567890123" };
  const r = G.ledgerReceipt(lg, "２０２６-12-001", { doc_no: "ym", doc_no_state: null, issuer, made: "2026-12-21 09:00" });
  assert.equal(r.receipt.date, "2026-12-20"); assert.equal(r.receipt.amount, 48400); assert.equal(r.receipt.buyer, "山田 太郎");
  assert.equal(r.receipt.proviso, "見本 山田様邸 工事代金として"); assert.equal(r.receipt.for_no, "2026-12-001");
  assert.deepEqual(r.receipt.by_rate, [{ rate: 10, amount: 44000, tax: 4400 }]); assert.equal(r.receipt.tax_shown, true);
  assert.equal(r.receipt.stamp_base, 44000); assert.equal(r.receipt.stamp.needed, false);          // 税抜 44,000円 は5万円未満
  assert.equal(r.no, "2026-12-001");
  const rr = r.ledger.rows.find((x) => x.kind === "receipt");
  assert.deepEqual([rr.no, rr.for_no, rr.date, rr.amount], ["2026-12-001", "2026-12-001", "2026-12-20", 48400]);
  // 同じ請求書からもう一度: 同じ番号・行は増えない・知らせる
  const again = G.ledgerReceipt(r.ledger, "2026-12-001", { doc_no: "ym", doc_no_state: r.doc_no_state, issuer });
  assert.equal(again.no, "2026-12-001"); assert.equal(again.ledger.rows.filter((x) => x.kind === "receipt").length, 1);
  assert.ok(again.notes.some((x) => x.includes("同じ番号")));
  // 次の請求書の領収書は次の番号(いまの下書きの番号 current は動かさない)
  const st0 = G.assignDocNos(null, "ym", { receipt: "2026-12-05" }).state;               // 下書きの領収書が 001 を使っている
  lg = G.ledgerAdd(r.ledger, [{ kind: "invoice", no: "2026-12-002", date: "2026-12-03", buyer: "鈴木工務店 御中", site: "鈴木 倉庫", total: 660000, paid: 0, amount: 660000, due: "", rates: [{ rate: 10, amount: 600000, tax: 60000 }] }]).ledger;
  lg = G.ledgerSetPaid(lg, "2026-12-002", "2026-12-21", "2026-12-21").ledger;
  const r2 = G.ledgerReceipt(lg, "2026-12-002", { doc_no: "ym", doc_no_state: st0, issuer, proviso: "倉庫 改修工事代金として" });
  assert.equal(r2.no, "2026-12-002"); assert.equal(r2.doc_no_state.current.receipt, "2026-12-001");
  assert.equal(r2.receipt.proviso, "倉庫 改修工事代金として");
  assert.equal(r2.receipt.stamp.amount, 200); assert.ok(r2.receipt.notes.some((x) => x.includes("200円の印紙")));
  // 着手金を差し引いた請求書: 内訳は書かない・税込の額で印紙の目安
  lg = G.ledgerAdd(lg, [{ kind: "invoice", no: "2026-12-003", date: "2026-12-04", buyer: "A", site: "B", total: 110000, paid: 50000, amount: 60000, due: "", rates: [{ rate: 10, amount: 100000, tax: 10000 }] }]).ledger;
  assert.equal(lg.rows.find((x) => x.no === "2026-12-003").rates, undefined);                  // 差し引いた請求書には残さない
  lg = G.ledgerSetPaid(lg, "2026-12-003", "2026-12-10", "2026-12-21").ledger;
  const r3 = G.ledgerReceipt(lg, "2026-12-003", { doc_no: "ym", doc_no_state: r2.doc_no_state, issuer });
  assert.deepEqual(r3.receipt.by_rate, []); assert.equal(r3.receipt.stamp_base, 60000); assert.equal(r3.receipt.stamp.amount, 200);
  assert.ok(r3.receipt.notes.some((x) => x.includes("差し引いた残り")));
  // 前の版の台帳(税率の合計なし): 税込の額で目安・知らせる。合計と合わない税率は捨てる
  lg = G.ledgerAdd(lg, [{ kind: "invoice", no: "2026-12-004", date: "2026-12-04", buyer: "C", site: "D", total: 55000, amount: 55000, due: "" },
    { kind: "invoice", no: "2026-12-005", date: "2026-12-04", buyer: "C", site: "D", total: 55000, amount: 55000, due: "", rates: [{ rate: 10, amount: 1, tax: 1 }] }]).ledger;
  assert.equal(lg.rows.find((x) => x.no === "2026-12-005").rates, undefined);
  lg = G.ledgerSetPaid(lg, "2026-12-004", "2026-12-10", "2026-12-21").ledger;
  const r4 = G.ledgerReceipt(lg, "2026-12-004", { doc_no: "ym", doc_no_state: r3.doc_no_state, issuer });
  assert.equal(r4.receipt.tax_shown, false); assert.equal(r4.receipt.stamp_base, 55000); assert.ok(r4.receipt.notes.some((x) => x.includes("前の版")));
  // 番号を付けない設定: 作れるが台帳に残らない
  const r5 = G.ledgerReceipt(lg, "2026-12-004", { doc_no: "", issuer });
  assert.equal(r5.no, ""); assert.ok(r5.notes.some((x) => x.includes("台帳に残りません")));
  // 止める: 無い番号・0円・お客様の名前なし
  assert.throws(() => G.ledgerReceipt(lg, "2026-12-099", {}), /ありません/);
  lg = G.ledgerAdd(lg, [{ kind: "invoice", no: "2026-12-006", date: "2026-12-04", buyer: "", total: 1000, amount: 1000 }, { kind: "invoice", no: "2026-12-007", date: "2026-12-04", buyer: "E", total: 1000, paid: 1000, amount: 0 }]).ledger;
  lg = G.ledgerSetPaid(lg, "2026-12-006", "2026-12-10", "2026-12-21").ledger; lg = G.ledgerSetPaid(lg, "2026-12-007", "2026-12-10", "2026-12-21").ledger;
  assert.throws(() => G.ledgerReceipt(lg, "2026-12-006", {}), /お客様の名前/);
  assert.throws(() => G.ledgerReceipt(lg, "2026-12-007", {}), /0円/);
  // 下書きの領収書の行には、もとの請求書の番号が付く
  const both = G.ledgerRowsFrom(out, { invoice: "2026-12-010", receipt: "2026-12-010" });
  assert.equal(both.find((x) => x.kind === "receipt").for_no, "2026-12-010");
  // 下書きから作る領収書(makeReceipt)の答えは前の版と同じ
  assert.deepEqual(out.receipt.by_rate, [{ rate: 10, amount: 44000, tax: 4400 }]); assert.equal(out.receipt.tax_shown, true);
});
t("0.18.0 入金日はあるが領収書をまだ作っていない請求書・CSV に対の番号(もとの請求書番号・領収書番号)", () => {
  const issuer = { name: "見本工務店", registration_number: "T1234567890123" };
  let lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000, due: "2026-12-31", rates: [{ rate: 10, amount: 50000, tax: 5000 }] },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "鈴木", site: "鈴木様邸", total: 33000, amount: 33000, due: "" },
    { kind: "invoice", no: "2026-12-003", date: "2026-12-03", buyer: "田中", site: "", total: 22000, amount: 22000, due: "" },
    { kind: "invoice", no: "2026-12-004", date: "2026-12-03", buyer: "佐藤", total: 11000, paid: 11000, amount: 0, due: "" },
    { kind: "estimate", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000 },
  ], "2026-12-13 20:50").ledger;
  // 入金日が無いうちは「領収書まだ」に数えない
  let st = G.ledgerReceiptStatus(lg);
  assert.equal(st.pending.length, 0); assert.equal(G.ledgerSummary(lg).no_receipt, 0);
  lg = G.ledgerSetPaid(lg, "2026-12-002", "2026-12-12", "2026-12-13").ledger;
  lg = G.ledgerSetPaid(lg, "2026-12-001", "2026-12-10", "2026-12-13").ledger;
  lg = G.ledgerSetPaid(lg, "2026-12-004", "2026-12-10", "2026-12-13").ledger;   // 0円(全額受け取り済み)は数えない
  st = G.ledgerReceiptStatus(lg);
  assert.deepEqual(st.pending.map((x) => x.no), ["2026-12-001", "2026-12-002"]);  // 入金日の古い順
  assert.equal(st.pending_total, 88000); assert.equal(st.done.length, 0);
  let s = G.ledgerSummary(lg);
  assert.deepEqual([s.no_receipt, s.no_receipt_total, s.unpaid, s.unpaid_total], [2, 88000, 1, 22000]);
  // 領収書を作ると「まだ」から外れ、対の番号が付く
  const r1 = G.ledgerReceipt(lg, "2026-12-001", { doc_no: "ym", doc_no_state: null, issuer, made: "2026-12-13 20:55" });
  lg = r1.ledger;
  st = G.ledgerReceiptStatus(lg);
  assert.deepEqual(st.pending.map((x) => x.no), ["2026-12-002"]); assert.equal(st.pending_total, 33000);
  assert.deepEqual(st.done.map((x) => [x.no, x.receipts]), [["2026-12-001", [r1.no]]]);
  assert.deepEqual(st.by_invoice["2026-12-001"], [r1.no]); assert.deepEqual(st.by_invoice["2026-12-003"], []);
  s = G.ledgerSummary(lg);
  assert.deepEqual([s.no_receipt, s.no_receipt_total, s.receipt], [1, 33000, 1]);
  // CSV: 領収書の行に もとの請求書番号、請求書の行に 領収書番号。期間で領収書の行を外しても、請求書の行の領収書番号は欠けない
  const lines = G.ledgerCsv(lg).csv.slice(1).trim().split("\r\n");
  assert.equal(lines.length, 7);   // 見出し+請求書4+見積書1+領収書1
  const inv1 = lines.find((x) => x.startsWith("請求書,2026-12-001,"));
  assert.ok(inv1.endsWith(",2026-12-10,2026-12-13 20:50,," + r1.no), inv1);
  const rc1 = lines.find((x) => x.startsWith("領収書,"));
  assert.ok(rc1.endsWith(",2026-12-001,"), rc1); assert.ok(rc1.startsWith("領収書," + r1.no + ",2026-12-10,山田,山田様邸,55000,0,55000,,,2026-12-13 20:55"), rc1);
  assert.ok(lines.find((x) => x.startsWith("見積書,")).endsWith(",,"));
  const only = G.ledgerCsv(lg, { to: "2026-12-01" }).csv.slice(1).trim().split("\r\n");
  assert.equal(only.length, 3); assert.ok(only.some((x) => x.startsWith("請求書,2026-12-001,") && x.endsWith("," + r1.no)));
  // 下書きから3つの書類を作った時の領収書(for_no 付き)も「作った」に数える
  lg = G.ledgerAdd(lg, [{ kind: "receipt", no: "2026-12-009", date: "2026-12-12", buyer: "鈴木", site: "鈴木様邸", total: 33000, amount: 33000, for_no: "2026-12-002" }]).ledger;
  st = G.ledgerReceiptStatus(lg);
  assert.equal(st.pending.length, 0); assert.equal(G.ledgerSummary(lg).no_receipt, 0);
  // 壊れた台帳・空でも止まらない
  assert.deepEqual(G.ledgerReceiptStatus("壊れた").pending, []); assert.equal(G.ledgerSummary(null).no_receipt, 0);
});
t("0.19.0 台帳の CSV を読み戻す(いまの台帳に足す・同じ番号は端末の行を残す・Excel で保存し直した CSV・次の番号は続きから)", () => {
  // 前の端末: 請求書2件(1件は入金日つき)・見積書・領収書(もとの請求書番号つき)・式よけの ' が付くお客様の名前
  let old = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000, due: "2026-12-31" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "=鈴木", site: "鈴木, 2階", total: 33000, paid: 10000, amount: 23000, due: "" },
    { kind: "estimate", no: "2026-12-005", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000 },
  ], "2026-12-14 20:50").ledger;
  old = G.ledgerSetPaid(old, "2026-12-001", "2026-12-10", "2026-12-14").ledger;
  old = G.ledgerReceipt(old, "2026-12-001", { doc_no: "ym", doc_no_state: null, issuer: { name: "見本工務店" }, made: "2026-12-14 20:55" }).ledger;
  const csv = G.ledgerCsv(old).csv;
  // 新しい端末(空): そのまま全部戻る。並びが違っても中身は同じ
  let r = G.ledgerImportCsv(null, csv, { doc_no_state: null });
  assert.deepEqual([r.added, r.kept, r.filled, r.skipped.length], [4, 0, 0, 0]);
  const key = (lg) => G.normalizeLedger(lg).rows.map((x) => [x.kind, x.no, x.date, x.buyer, x.site, x.total, x.paid, x.amount, x.due, x.paid_on || "", x.for_no || ""].join("|")).sort();
  assert.deepEqual(key(r.ledger), key(old));
  assert.ok(G.normalizeLedger(r.ledger).rows.some((x) => x.buyer === "=鈴木" && x.site === "鈴木, 2階"));   // ' を外し、カンマも戻る
  assert.equal(G.ledgerCsv(r.ledger).csv, csv);   // 書き出し→読み戻し→書き出しで同じ
  // 次の番号は続きから(請求書 2026-12 は 002 まで・領収書は 001・見積書は 005 まで)
  assert.equal(r.raised, 3);
  assert.deepEqual(r.doc_no_state.counters, { "invoice:2026-12": 2, "receipt:2026-12": 1, "estimate:2026-12": 5 });
  assert.equal(G.assignDocNos(r.doc_no_state, "ym", { invoice: "2026-12-20" }).numbers.invoice, "2026-12-003");
  assert.ok(r.notes.some((x) => x.includes("税率ごとの内訳")));
  // 読み戻した台帳でも、入金日・領収書まだ・期限の答えは前の端末と同じ
  assert.deepEqual(G.ledgerSummary(r.ledger), G.ledgerSummary(old));
  // いまの端末に同じ番号がある: 端末の行を残す。端末に入金日が無く CSV にある時だけ入金日を足す。端末の番号の方が先なら下げない
  let now = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田(新)", site: "山田様邸", total: 66000, amount: 66000, due: "" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "鈴木", total: 33000, amount: 33000, due: "" },
  ]).ledger;
  now = G.ledgerSetPaid(now, "2026-12-002", "2026-12-12", "2026-12-14").ledger;
  r = G.ledgerImportCsv(now, csv, { doc_no_state: { mode: "ym", counters: { "invoice:2026-12": 9 } } });
  assert.deepEqual([r.added, r.kept, r.filled], [2, 1, 1]);
  const rows = G.normalizeLedger(r.ledger).rows;
  const i1 = rows.find((x) => x.kind === "invoice" && x.no === "2026-12-001"), i2 = rows.find((x) => x.kind === "invoice" && x.no === "2026-12-002");
  assert.deepEqual([i1.buyer, i1.amount, i1.paid_on], ["山田(新)", 66000, "2026-12-10"]);   // 端末の行のまま・入金日だけ足す
  assert.deepEqual([i2.buyer, i2.paid_on], ["鈴木", "2026-12-12"]);                         // 端末の入金日は変えない
  assert.equal(r.doc_no_state.counters["invoice:2026-12"], 9);
  // Excel で開いて保存し直した CSV(Shift_JIS・列の並びが違う・日付が 2026/12/1・金額が 12,000・最後の列が無い・式よけの ' が無い)
  const xl = "書類番号,書類,日付,お客様,現場名,合計(税込),既入金,請求・領収の金額,支払期限,入金日\r\n" +
    "2026-0007,請求書,2026/12/3,田中,,\"12,000\",,\"¥12,000\",2027/1/31,2026/12/9\r\n" +
    "2026-0008,納品書,2026/12/3,田中,,1000,,1000,,\r\n" +
    "2026-12-01,請求書,2026/12/3,田中,,1000,,1000,,\r\n" +
    "2026-0009,請求書,2026/12/3,田中,,千円,,1000,,\r\n" +
    "2026-0007,請求書,2026/12/4,田中,,5000,,5000,,\r\n" +
    "2026-0010,見積書,2026/2/30,田中,,5000,,5000,,\r\n";
  const sjis = new Uint8Array(Buffer.from("8f9197de94d48d862c8f9197de2c93fa95742c82a88b71976c2c8cbb8fea96bc2c8d878c762890c58d9e292c8af993fc8be02c90bf8b81814597cc8efb82cc8be08a7a2c8e7895a58afa8cc02c93fc8be093fa0d0a323032362d303030372c90bf8b818f912c323032362f31322f332c936392862c2c2231322c303030222c2c225c31322c303030222c323032372f312f33312c323032362f31322f390d0a323032362d303030382c945b95698f912c323032362f31322f332c936392862c2c313030302c2c313030302c2c0d0a323032362d31322d30312c90bf8b818f912c323032362f31322f332c936392862c2c313030302c2c313030302c2c0d0a323032362d303030392c90bf8b818f912c323032362f31322f332c936392862c2c90e7897e2c2c313030302c2c0d0a323032362d303030372c90bf8b818f912c323032362f31322f342c936392862c2c353030302c2c353030302c2c0d0a323032362d303031302c8ca990cf8f912c323032362f322f33302c936392862c2c353030302c2c353030302c2c0d0a", "hex"));   // xl を Shift_JIS(cp932)にした物(¥ は 0x5C)
  const text = G.ledgerCsvText(sjis);
  assert.ok(text.startsWith("書類番号,書類,"), text.slice(0, 20));
  r = G.ledgerImportCsv(null, text, { doc_no_state: null });
  assert.deepEqual([r.added, r.skipped.map((x) => x.line)], [2, [3, 4, 5, 6]]);
  assert.ok(r.skipped[0].reason.includes("書類の種類")); assert.ok(r.skipped[1].reason.includes("書類番号の形")); assert.ok(r.skipped[2].reason.includes("金額")); assert.ok(r.skipped[3].reason.includes("2回"));
  const t7 = G.normalizeLedger(r.ledger).rows.find((x) => x.no === "2026-0007");
  assert.deepEqual([t7.date, t7.total, t7.amount, t7.paid, t7.due, t7.paid_on], ["2026-12-03", 12000, 12000, 0, "2027-01-31", "2026-12-09"]);
  assert.equal(G.normalizeLedger(r.ledger).rows.find((x) => x.no === "2026-0010").date, "");   // ありえない日付は空
  assert.equal(r.doc_no_state.counters["invoice:2026"], 7);
  assert.equal(G.ledgerCsvText(new TextEncoder().encode(csv)), csv.replace(/^\uFEFF/, ""));   // UTF-8 はそのまま(頭の BOM は読む時に外れる)
  // 止める: 見出しの違う CSV・空。台帳は 3000 件まで(端末の行は外さない)
  assert.throws(() => G.ledgerImportCsv(null, "名前,登録番号\r\n山田,T1\r\n"), /列がありません/);
  assert.throws(() => G.ledgerImportCsv(null, ""), /空です/);
  const many = { format: 1, rows: Array.from({ length: G.LEDGER_MAX }, (_, i) => ({ kind: "estimate", no: "2025-" + String(i + 1).padStart(4, "0"), date: "2025-01-01", buyer: "A", site: "", total: 1, paid: 0, amount: 1, due: "" })) };
  r = G.ledgerImportCsv(many, csv);
  assert.equal(G.normalizeLedger(r.ledger).rows.length, G.LEDGER_MAX); assert.equal(r.added, 0); assert.ok(r.skipped.every((x) => x.reason.includes("件まで")));
  assert.equal(r.doc_no_state, undefined);   // 番号の状態を渡さなければ触らない
});
t("0.20.0 書き損じの印(行は消さない・合計と未入金と領収書まだから外す・CSV に列・読み戻し)", () => {
  let lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000, due: "2026-12-10" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "山田", site: "山田様邸", total: 33000, amount: 33000, due: "2026-12-10" },
    { kind: "invoice", no: "2026-12-003", date: "2026-12-03", buyer: "鈴木", site: "鈴木様邸", total: 11000, amount: 11000, due: "" },
  ], "2026-12-15 20:50").ledger;
  const before = G.ledgerCsv(lg).csv;
  assert.ok(!before.includes("書き損じ"));   // 印が無ければ前の版と同じ CSV
  // 金額を間違えた 002 を書き損じに: 行は残り、未入金・期限切れ・合計から外れる
  let r = G.ledgerSetVoid(lg, "invoice", "2026-12-002", true, "2026-12-15");
  lg = r.ledger;
  assert.equal(G.normalizeLedger(lg).rows.length, 3);
  assert.equal(r.row.voided, "2026-12-15"); assert.ok(r.notes.some((x) => x.includes("使ったまま")));
  let s = G.ledgerSummary(lg);
  assert.deepEqual([s.count, s.invoice, s.voided, s.invoiced, s.unpaid, s.unpaid_total], [3, 2, 1, 66000, 2, 66000]);
  const d = G.ledgerDues(lg, "2026-12-15");
  assert.deepEqual(d.overdue.map((x) => x.no), ["2026-12-001"]);
  assert.deepEqual(G.overdueNosFor(lg, "2026-12-001", "2026-12-15"), ["2026-12-001"]);   // 同じお客様の書き損じはまとめない
  assert.throws(() => G.ledgerReminder(lg, ["2026-12-002"], "2026-12-15", {}), /書き損じ/);
  assert.throws(() => G.ledgerSetPaid(lg, "2026-12-002", "2026-12-14", "2026-12-15"), /書き損じ/);
  assert.throws(() => G.ledgerReceipt(lg, "2026-12-002", { doc_no: "ym" }), /書き損じ/);
  // 入金日のある請求書は書き損じにしない。存在しない番号・今日の日付が無い時も止める
  lg = G.ledgerSetPaid(lg, "2026-12-001", "2026-12-12", "2026-12-15").ledger;
  assert.throws(() => G.ledgerSetVoid(lg, "invoice", "2026-12-001", true, "2026-12-15"), /入金日/);
  assert.throws(() => G.ledgerSetVoid(lg, "invoice", "2026-12-099", true, "2026-12-15"), /ありません/);
  assert.throws(() => G.ledgerSetVoid(lg, "invoice", "2026-12-003", true, ""), /今日/);
  // 領収書を書き損じにすると、もとの請求書は「領収書まだ」に戻り、作り直すと新しい番号になる
  let rc = G.ledgerReceipt(lg, "2026-12-001", { doc_no: "ym", doc_no_state: null, issuer: { name: "見本" }, made: "2026-12-15 20:55" });
  lg = rc.ledger; const rno = rc.no; let st = rc.doc_no_state;
  assert.equal(G.ledgerSummary(lg).no_receipt, 0);
  r = G.ledgerSetVoid(lg, "receipt", rno, true, "2026-12-15"); lg = r.ledger;
  assert.ok(r.notes.some((x) => x.includes("2026-12-001")));
  s = G.ledgerSummary(lg);
  assert.deepEqual([s.no_receipt, s.receipt, s.received, s.voided], [1, 0, 0, 2]);
  assert.deepEqual(G.ledgerReceiptStatus(lg).pending.map((x) => x.no), ["2026-12-001"]);
  rc = G.ledgerReceipt(lg, "2026-12-001", { doc_no: "ym", doc_no_state: st, issuer: { name: "見本" } });
  assert.notEqual(rc.no, rno); assert.ok(!rc.notes.some((x) => x.includes("前に領収書番号")));
  lg = rc.ledger;
  // 同じ番号で書類を作り直しても印は残り、知らせる
  r = G.ledgerAdd(lg, [{ kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "山田", site: "山田様邸", total: 30000, amount: 30000, due: "" }], "2026-12-15 21:00");
  assert.equal(G.normalizeLedger(r.ledger).rows.find((x) => x.no === "2026-12-002").voided, "2026-12-15");
  assert.ok(r.notes.some((x) => x.includes("書き損じの印")));
  // CSV: 右端に「書き損じ」の列(前からの列の並びは同じ)。読み戻すと印も戻る
  const csv = G.ledgerCsv(lg).csv;
  assert.ok(csv.startsWith("\uFEFF" + G.LEDGER_COLS.join(",") + ",書き損じ\r\n"), csv.slice(0, 200));
  assert.ok(csv.split("\r\n").some((x) => x.startsWith("請求書,2026-12-002,") && x.endsWith(",2026-12-15")));
  const back = G.ledgerImportCsv(null, csv);
  const bl = G.normalizeLedger(back.ledger);
  assert.equal(bl.rows.filter((x) => x.voided).length, 2);
  assert.deepEqual(G.ledgerSummary(bl), G.ledgerSummary(lg));
  // 印を外すと元に戻る
  r = G.ledgerSetVoid(lg, "invoice", "2026-12-002", false); lg = r.ledger;
  assert.equal(G.ledgerSummary(lg).unpaid, 2);
  assert.ok(G.ledgerSetVoid(lg, "invoice", "2026-12-002", false).notes[0].includes("付いていません"));
  // 壊れた日付の印は読まない
  assert.equal(G.normalizeLedger({ rows: [{ kind: "estimate", no: "2026-12-001", total: 1, amount: 1, voided: "2026-02-30" }] }).rows[0].voided, undefined);
});
t("0.21.0 書き損じにした番号の下書きを作り直すと、新しい番号で作る(打ち直さない)", () => {
  const dates = { estimate: "2026-12-01", invoice: "2026-12-01", receipt: "2026-12-05" };
  let a = G.assignDocNos(null, "ym", dates);
  assert.deepEqual(a.numbers, { estimate: "2026-12-001", invoice: "2026-12-001", receipt: "2026-12-001" });
  let lg = G.ledgerAdd(null, [
    { kind: "estimate", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000 },
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000, due: "2026-12-31" },
    { kind: "receipt", no: "2026-12-001", date: "2026-12-05", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000, for_no: "2026-12-001" },
  ], "2026-12-16 15:50").ledger;
  // 印が無ければ、台帳を渡しても番号は変わらない(前の版と同じ)
  let b = G.assignDocNos(a.state, "ym", dates, lg);
  assert.deepEqual(b.numbers, a.numbers); assert.deepEqual(b.renumbered, []); assert.deepEqual(b.notes, []);
  // 請求書 001 を書き損じに → 同じ下書きで作り直すと、請求書だけ 002(見積書・領収書は同じ番号のまま)
  lg = G.ledgerSetVoid(lg, "invoice", "2026-12-001", true, "2026-12-16").ledger;
  b = G.assignDocNos(a.state, "ym", dates, lg);
  assert.deepEqual(b.numbers, { estimate: "2026-12-001", invoice: "2026-12-002", receipt: "2026-12-001" });
  assert.deepEqual(b.renumbered.map((x) => [x.kind, x.old, x.no]), [["invoice", "2026-12-001", "2026-12-002"]]);
  assert.ok(b.notes.some((x) => x.includes("2026-12-001") && x.includes("新しい番号 2026-12-002") && x.includes("書き損じのまま")), b.notes.join("|"));
  // 台帳を渡さなければ前の版と同じ(番号は変えない)
  assert.equal(G.assignDocNos(a.state, "ym", dates).numbers.invoice, "2026-12-001");
  // 新しい番号で台帳に残すと、001 は書き損じのまま・002 は印なしで金額に入る。領収書のもとの請求書は 002 に
  const out = G.fromMemo({ site: "山田様邸", date: "2026-12-01", memo: "クロス張替え 10㎡ @5000" }, ISSUER, { buyer: "山田" });
  const rows = G.ledgerRowsFrom(out, b.numbers);
  lg = G.ledgerAdd(lg, rows, "2026-12-16 15:55").ledger;
  const L = G.normalizeLedger(lg);
  assert.equal(L.rows.find((x) => x.kind === "invoice" && x.no === "2026-12-001").voided, "2026-12-16");
  assert.equal(L.rows.find((x) => x.kind === "invoice" && x.no === "2026-12-002").voided, undefined);
  const s = G.ledgerSummary(lg);
  assert.deepEqual([s.invoice, s.voided, s.invoiced], [1, 1, out.invoice.grand_total]);
  if (out.receipt) assert.equal(L.rows.find((x) => x.kind === "receipt" && x.no === "2026-12-001").for_no, "2026-12-002");
  // もう一度作り直しても 002 のまま(何度も番号を進めない)
  const c = G.assignDocNos(b.state, "ym", dates, lg);
  assert.deepEqual(c.numbers, b.numbers); assert.deepEqual(c.renumbered, []);
  // 見積書だけ書き損じなら見積書だけ新しい番号。別の種類の同じ番号には効かない
  const lg2 = G.ledgerSetVoid(lg, "estimate", "2026-12-001", true, "2026-12-16").ledger;
  const e = G.assignDocNos(c.state, "ym", dates, lg2);
  assert.deepEqual(e.numbers, { estimate: "2026-12-002", invoice: "2026-12-002", receipt: "2026-12-001" });
  // 番号を付けない設定・その書類の日付が無い時は何もしない
  assert.deepEqual(G.assignDocNos(c.state, "", dates, lg2).renumbered, []);
  const f = G.assignDocNos(c.state, "ym", { estimate: "2026-12-01", invoice: "2026-12-01", receipt: "" }, G.ledgerSetVoid(lg2, "receipt", "2026-12-001", true, "2026-12-16").ledger);
  assert.equal(f.numbers.receipt, "2026-12-001"); assert.ok(!f.renumbered.some((x) => x.kind === "receipt"));
  // 壊れた台帳を渡しても止まらない
  assert.deepEqual(G.assignDocNos(c.state, "ym", dates, "{壊れた").numbers, c.numbers);
  assert.ok(G.VERSION >= "0.20.0");
});
t("0.22.0 入金日を外す・変える時、その請求書から作った領収書を知らせる(領収書の行は動かさない)", () => {
  let lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸", total: 55000, amount: 55000, due: "2026-12-31" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-02", buyer: "佐藤", site: "佐藤様邸", total: 33000, amount: 33000, due: "2026-12-31" },
  ], "2026-12-17 09:00").ledger;
  lg = G.ledgerSetPaid(lg, "2026-12-001", "2026-12-10", "2026-12-17").ledger;
  const made = G.ledgerReceipt(lg, "2026-12-001", { doc_no: "ym", doc_no_state: null, made: "2026-12-17 09:10" });
  lg = made.ledger;
  assert.equal(made.no, "2026-12-001");
  // 入金日を外す → 領収書が残っていると知らせ、領収書の行はそのまま(勝手に書き損じにしない)
  let r = G.ledgerSetPaid(lg, "2026-12-001", "", "2026-12-17");
  assert.equal(r.row.paid_on, undefined);
  assert.deepEqual(r.receipts.map((x) => [x.no, x.date]), [["2026-12-001", "2026-12-10"]]);
  assert.ok(r.notes.some((x) => x.includes("領収書 2026-12-001(受け取った日 2026-12-10)") && x.includes("書き損じにしてください")), r.notes.join("|"));
  const rc = G.normalizeLedger(r.ledger).rows.find((x) => x.kind === "receipt");
  assert.equal(rc.voided, undefined); assert.equal(rc.for_no, "2026-12-001");
  // 領収書を書き損じにしてから外すと、もう知らせない
  let lg2 = G.ledgerSetVoid(lg, "receipt", "2026-12-001", true, "2026-12-17").ledger;
  r = G.ledgerSetPaid(lg2, "2026-12-001", "", "2026-12-17");
  assert.deepEqual(r.receipts, []); assert.ok(!r.notes.some((x) => x.includes("書き損じにしてください")));
  // 入金日を変える → 前の入金日で作った領収書は受け取った日が前のままと知らせる。作り直すと同じ番号で新しい日
  r = G.ledgerSetPaid(lg, "2026-12-001", "2026-12-12", "2026-12-17");
  assert.equal(r.row.paid_on, "2026-12-12");
  assert.ok(r.notes.some((x) => x.includes("前の入金日 2026-12-10") && x.includes("2026-12-12 に直す") && x.includes("同じ領収書番号")), r.notes.join("|"));
  const again = G.ledgerReceipt(r.ledger, "2026-12-001", { doc_no: "ym", doc_no_state: made.doc_no_state });
  assert.equal(again.no, "2026-12-001");
  assert.equal(G.normalizeLedger(again.ledger).rows.find((x) => x.kind === "receipt").date, "2026-12-12");
  // 同じ日を付け直す・領収書の無い請求書では何も足さない(前の版と同じ)
  assert.deepEqual(G.ledgerSetPaid(lg, "2026-12-001", "2026-12-10", "2026-12-17").notes, []);
  assert.deepEqual(G.ledgerSetPaid(lg, "2026-12-002", "2026-12-10", "2026-12-17").notes, []);
  r = G.ledgerSetPaid(G.ledgerSetPaid(lg, "2026-12-002", "2026-12-10", "2026-12-17").ledger, "2026-12-002", "", "2026-12-17");
  assert.deepEqual([r.notes, r.receipts], [[], []]);
  // 3つの書類を作った時の領収書(for_no 付き・受け取った日が入金日と違う)は、日を変えても「前の入金日」の知らせは出さない
  let lg3 = G.ledgerAdd(lg, [{ kind: "receipt", no: "2026-12-002", date: "2026-12-02", buyer: "佐藤", total: 33000, amount: 33000, for_no: "2026-12-002" }]).ledger;
  lg3 = G.ledgerSetPaid(lg3, "2026-12-002", "2026-12-05", "2026-12-17").ledger;
  r = G.ledgerSetPaid(lg3, "2026-12-002", "2026-12-06", "2026-12-17");
  assert.deepEqual(r.notes, []);
  r = G.ledgerSetPaid(lg3, "2026-12-002", "", "2026-12-17");
  assert.ok(r.notes[0].includes("領収書 2026-12-002(受け取った日 2026-12-02)"));
});
t("0.23.0 書き損じの番号と作り直した番号を台帳・CSV で対にする", () => {
  const dates = { estimate: "2026-12-01", invoice: "2026-12-01", receipt: "2026-12-05" };
  const a = G.assignDocNos(null, "ym", dates);
  const out = G.fromMemo({ site: "山田様邸", date: "2026-12-01", memo: "クロス張替え 10㎡ @5000" }, ISSUER, { buyer: "山田" });
  let lg = G.ledgerAdd(null, G.ledgerRowsFrom(out, a.numbers), "2026-12-17 20:00").ledger;
  // 対の無い台帳の CSV は前の版と同じ(右端の列は増えない)
  const plain = G.ledgerCsv(lg).csv;
  assert.ok(!plain.includes("作り直す前の番号") && !plain.includes("作り直した番号"));
  assert.equal(G.ledgerSummary(lg).redone, 0);
  // 請求書 001 を書き損じ → 作り直すと 002 の行に「作り直す前の番号 001」
  lg = G.ledgerSetVoid(lg, "invoice", "2026-12-001", true, "2026-12-17").ledger;
  const b = G.assignDocNos(a.state, "ym", dates, lg);
  assert.deepEqual(G.redoMap(b.renumbered), { invoice: "2026-12-001" });
  lg = G.ledgerAdd(lg, G.ledgerRowsFrom(out, b.numbers, G.redoMap(b.renumbered)), "2026-12-17 20:05").ledger;
  let L = G.normalizeLedger(lg);
  const inv2 = L.rows.find((x) => x.kind === "invoice" && x.no === "2026-12-002");
  assert.equal(inv2.redo_of, "2026-12-001");
  assert.equal(L.rows.find((x) => x.kind === "invoice" && x.no === "2026-12-001").redo_of, undefined);
  // 見積書・領収書は番号が変わらないので対は付かない(領収書のもとの請求書は 002)
  assert.equal(L.rows.find((x) => x.kind === "estimate").redo_of, undefined);
  if (out.receipt) assert.equal(L.rows.find((x) => x.kind === "receipt").redo_of, undefined);
  assert.equal(G.ledgerSummary(lg).redone, 1);
  // 同じ 002 をもう一度作っても(renumbered が空でも)対は消えない
  const c = G.assignDocNos(b.state, "ym", dates, lg);
  assert.deepEqual(c.renumbered, []);
  lg = G.ledgerAdd(lg, G.ledgerRowsFrom(out, c.numbers, G.redoMap(c.renumbered)), "2026-12-17 20:06").ledger;
  assert.equal(G.normalizeLedger(lg).rows.find((x) => x.kind === "invoice" && x.no === "2026-12-002").redo_of, "2026-12-001");
  // CSV: 右端に2列。001 の行に「作り直した番号 002」、002 の行に「作り直す前の番号 001」
  const csv = G.ledgerCsv(lg).csv, rows = G.parseCsv(csv), head = rows[0];
  assert.deepEqual(head.slice(-3), ["書き損じ", "作り直す前の番号", "作り直した番号"]);
  const ib = head.indexOf("作り直す前の番号"), ia = head.indexOf("作り直した番号"), ino = head.indexOf("書類番号"), ik = head.indexOf("書類");
  const r1 = rows.find((r) => r[ik] === "請求書" && r[ino] === "2026-12-001"), r2 = rows.find((r) => r[ik] === "請求書" && r[ino] === "2026-12-002");
  assert.deepEqual([r1[ib], r1[ia], r2[ib], r2[ia]], ["", "2026-12-002", "2026-12-001", ""]);
  // 期間で 002 の日だけに絞っても、対の番号は台帳の全体から引くので欠けない(ここでは同じ日なので両方)
  assert.ok(G.ledgerCsv(lg, { from: "2026-12-01", to: "2026-12-01" }).csv.includes("2026-12-002"));
  // 読み戻すと対も戻る。端末に同じ番号の行があって対が無い時は対だけ足す(金額は変えない)
  const back = G.ledgerImportCsv(null, csv);
  assert.equal(G.normalizeLedger(back.ledger).rows.find((x) => x.kind === "invoice" && x.no === "2026-12-002").redo_of, "2026-12-001");
  const bare = G.normalizeLedger(lg); bare.rows.forEach((x) => delete x.redo_of);
  const fill = G.ledgerImportCsv(bare, csv);
  assert.equal(fill.added, 0);
  assert.equal(G.normalizeLedger(fill.ledger).rows.find((x) => x.kind === "invoice" && x.no === "2026-12-002").redo_of, "2026-12-001");
  // 書き出し→読み戻し→書き出しで同じ CSV
  assert.equal(G.ledgerCsv(back.ledger).csv.replace(/\r\n/g, "\n"), csv.replace(/\r\n/g, "\n"));
  // 001 の印を外す時は「002 で作り直しています・両方が金額に入る」と知らせる(外すのは止めない)
  const off = G.ledgerSetVoid(lg, "invoice", "2026-12-001", false, "2026-12-17");
  assert.equal(off.row.voided, undefined);
  assert.ok(off.notes.some((x) => x.includes("2026-12-002 で作り直しています") && x.includes("両方が金額に入ります")), off.notes.join("|"));
  // 作り直した 002 を書き損じにすると「001 を作り直した書類」と知らせ、対の数から外す
  const v2 = G.ledgerSetVoid(lg, "invoice", "2026-12-002", true, "2026-12-17");
  assert.ok(v2.notes.some((x) => x.includes("2026-12-001 を作り直した書類")), v2.notes.join("|"));
  assert.equal(G.ledgerSummary(v2.ledger).redone, 0);
  // 自分の番号・形の違う番号は対にしない。壊れた redoMap の入力でも止まらない
  assert.equal(G.normalizeLedger({ rows: [{ kind: "invoice", no: "2026-12-003", total: 1, amount: 1, redo_of: "2026-12-003" }] }).rows[0].redo_of, undefined);
  assert.equal(G.normalizeLedger({ rows: [{ kind: "invoice", no: "2026-12-003", total: 1, amount: 1, redo_of: "=1+1" }] }).rows[0].redo_of, undefined);
  assert.deepEqual(G.redoMap(null), {}); assert.deepEqual(G.redoMap([{ kind: "invoice", old: "2026-12-001", no: "" }]), {});
});
t("0.24.0 作り直した請求書の入金のお願いに差し替えの一言", () => {
  const me = { name: "見本 田中内装", bank: "○○銀行 ○○支店 普通 1234567 タナカ タロウ" };
  let lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2026-12-001", date: "2026-12-01", buyer: "山田", site: "山田様邸 浴室", total: 55000, amount: 55000, due: "2026-12-31" },
    { kind: "invoice", no: "2026-12-002", date: "2026-12-03", buyer: "山田", site: "山田様邸 浴室", total: 53900, amount: 53900, due: "2026-12-31", redo_of: "2026-12-001" },
    { kind: "invoice", no: "2026-12-003", date: "2026-12-05", buyer: "山田", total: 11000, amount: 11000, due: "2026-12-10" },
  ]).ledger;
  // 001 に書き損じの印がある時だけ、002 の文に差し替えの一言と、渡していなければ消すようにという知らせ
  lg = G.ledgerSetVoid(lg, "invoice", "2026-12-001", true, "2026-12-03").ledger;
  const r = G.ledgerReminder(lg, "2026-12-002", "2026-12-21", me);
  assert.ok(r.text.includes("・請求書番号 2026-12-002(2026年12月3日付) 山田様邸 浴室\n  ご請求金額 53,900円/お支払期限 2026年12月31日\n  (先にお送りした請求書 2026-12-001 は書き損じのため、この請求書に差し替えております。お手数ですが 2026-12-001 は破棄をお願いいたします)"), r.text);
  assert.deepEqual(r.redo, [{ no: "2026-12-002", redo_of: "2026-12-001" }]);
  assert.ok(r.notes.some((x) => x.includes("2026-12-001 をお客様に渡していなければ、その一言を消してください")), r.notes.join("|"));
  assert.ok(!/損害金|法的|訴|督促/.test(r.text));
  assert.ok(!r.text.includes("ご請求金額 55,000円"));                                   // 書き損じの金額は入れない
  // まとめた時も、作り直した請求書の下にだけ一言(003 には付かない)
  const m = G.ledgerReminder(lg, ["2026-12-003", "2026-12-002"], "2026-12-21", me);
  assert.equal(m.text.split("先にお送りした請求書").length - 1, 1);
  assert.ok(m.text.indexOf("2026-12-003") < m.text.indexOf("先にお送りした請求書"));      // 古い期限の 003 が先・一言は 002 の下
  assert.equal(m.total, 64900);
  // 001 の印を外した(両方が生きている)時・作り直しでない請求書には一言を入れない
  const off = G.ledgerSetVoid(lg, "invoice", "2026-12-001", false, "2026-12-04").ledger;
  const o = G.ledgerReminder(off, "2026-12-002", "2026-12-21", me);
  assert.ok(!o.text.includes("差し替え")); assert.deepEqual(o.redo, []);
  const plain = G.ledgerReminder(lg, "2026-12-003", "2026-12-21", me);
  assert.ok(!plain.text.includes("差し替え")); assert.deepEqual(plain.redo, []);
  // 前の番号の行が台帳に無い時(読み戻しで欠けた等)も一言を入れない・止まらない
  const lone = G.ledgerAdd(null, [{ kind: "invoice", no: "2026-12-005", date: "2026-12-05", buyer: "山田", total: 1100, amount: 1100, due: "2026-12-31", redo_of: "2026-12-004" }]).ledger;
  assert.ok(!G.ledgerReminder(lone, "2026-12-005", "2026-12-21", me).text.includes("差し替え"));
  // 書き損じの 001 そのものの文は作らない(前の版と同じ)
  assert.throws(() => G.ledgerReminder(lg, "2026-12-001", "2026-12-21", me), /書き損じ/);
});
t("0.25.0 自分の登録が終わる日以後の取引の請求書には登録番号を書かない", () => {
  const memo = "クロス張替え 10㎡ @1000\nお茶 2本 @150 ※";
  const make = (date, opts) => G.fromMemo({ site: "見本 山田様邸", date, memo }, ISSUER, Object.assign({ buyer: "見本 山田 太郎 様" }, opts || {}));
  // 終わる日を入れていない時は前の版と同じ(登録番号を書く・検査を通る)
  const plain = make("2027-01-05");
  assert.equal(plain.invoice.invoice.issuer.registration_number, "T9000000000000");
  assert.equal(plain.invoice.check.ok, true);
  assert.equal(plain.invoice.registration.ended, false);
  assert.deepEqual(plain.invoice.registration.notes, []);
  // 2027-01-01 に終わる人の 2027-01-05 の取引: 登録番号を消し、「登録番号がない」は直す所にしない
  const after = make("2027-01-05", { reg_end: "2027-01-01" });
  assert.equal(after.invoice.invoice.issuer.registration_number, "");
  assert.equal(after.invoice.registration.ended, true);
  assert.equal(after.invoice.registration.removed, "T9000000000000");
  assert.ok(after.invoice.registration.notes[0].includes("消費税法 第57条の5"));
  assert.ok(after.invoice.registration.notes[0].includes("登録番号 T9000000000000 を書いていません"));
  assert.equal(after.invoice.check.ok, true, JSON.stringify(after.invoice.check.errors));
  assert.ok(!after.invoice.check.errors.concat(after.invoice.check.warnings).some((m) => /REGNO/.test(m.code)));
  // 金額は変えない(値段の決め方はお客様との約束で、このアプリは判断しない)
  assert.equal(after.invoice.grand_total, plain.invoice.grand_total);
  // 領収書・差し込みの値にも登録番号が入らない
  assert.equal(after.receipt.issuer.registration_number, "");
  assert.equal(G.docData(after, {}, "invoice").fields["登録番号"], "");
  // 当日も「以後」に入る
  assert.equal(make("2027-01-01", { reg_end: "2027-01-01" }).invoice.registration.ended, true);
  // 前の日の取引は登録番号を書き、31日以内なら知らせる
  const before = make("2026-12-28", { reg_end: "2027-01-01" });
  assert.equal(before.invoice.invoice.issuer.registration_number, "T9000000000000");
  assert.equal(before.invoice.registration.soon, true);
  assert.ok(before.invoice.registration.notes[0].includes("あと 4 日"));
  assert.equal(make("2026-11-16", { reg_end: "2027-01-01" }).invoice.registration.notes.length, 0);   // まだ先なら何も出さない
  // 暦に無い日・形の違う日は「なし」と同じ(作った日付で判断しない)
  assert.equal(make("2027-01-05", { reg_end: "2027-02-30" }).invoice.invoice.issuer.registration_number, "T9000000000000");
  assert.equal(make("2027-01-05", { reg_end: "あした" }).invoice.registration.ended, false);
  // 登録番号の無い人(免税事業者)には何もしない
  const none = G.fromMemo({ site: "s", date: "2027-01-05", memo }, { name: "見本", registration_number: "" }, { reg_end: "2027-01-01" });
  assert.equal(none.invoice.registration.ended, false);
  // 設定に残る・暦に無い日は残さない
  assert.equal(G.normalizeSettings({ reg_end: "2027-01-01" }).reg_end, "2027-01-01");
  assert.equal(G.normalizeSettings({ reg_end: "2027-13-01" }).reg_end, "");
  assert.equal(G.normalizeSettings({}).reg_end, "");
  assert.equal(JSON.parse(G.exportSettings({ reg_end: "2027-01-01" }, null, new Date(0))).settings.reg_end, "2027-01-01");
});
t("0.26.0 台帳の請求書から作る領収書も、登録が終わった後の取引なら登録番号を書かない", () => {
  const issuer = { name: "見本 田中内装", registration_number: "T1234567890123" };
  let lg = G.ledgerAdd(null, [
    { kind: "invoice", no: "2027-01-001", date: "2027-01-05", buyer: "山田 太郎", site: "山田様邸", total: 66000, paid: 0, amount: 66000, due: "", rates: [{ rate: 10, amount: 60000, tax: 6000 }] },
    { kind: "invoice", no: "2026-12-020", date: "2026-12-26", buyer: "鈴木 花子", site: "鈴木様邸", total: 66000, paid: 0, amount: 66000, due: "", rates: [{ rate: 10, amount: 60000, tax: 6000 }] },
  ], "2027-01-05 10:00").ledger;
  lg = G.ledgerSetPaid(lg, "2027-01-001", "2027-01-20", "2027-01-20").ledger;
  lg = G.ledgerSetPaid(lg, "2026-12-020", "2027-01-10", "2027-01-20").ledger;
  // 設定が空なら前の版と同じ(登録番号あり・税率ごとの内訳・税抜の額で印紙の目安)
  const plain = G.ledgerReceipt(lg, "2027-01-001", { doc_no: "ym", doc_no_state: null, issuer });
  assert.equal(plain.receipt.issuer.registration_number, "T1234567890123");
  assert.equal(plain.registration.ended, false); assert.equal(plain.receipt.tax_shown, true); assert.equal(plain.receipt.stamp_base, 60000);
  assert.ok(!plain.notes.some((x) => x.includes("登録が終わる日")));
  // 取引日 2027-01-05 が終わる日 2027-01-01 以後: 登録番号を書かない・税込の額で印紙の目安・知らせる・金額は同じ
  const after = G.ledgerReceipt(lg, "2027-01-001", { doc_no: "ym", doc_no_state: null, issuer, reg_end: "２０２７-01-01" });
  assert.equal(after.receipt.issuer.registration_number, ""); assert.equal(after.registration.ended, true);
  assert.equal(after.receipt.amount, 66000); assert.equal(after.receipt.date, "2027-01-20");
  assert.equal(after.receipt.tax_shown, false); assert.equal(after.receipt.stamp_base, 66000); assert.equal(after.receipt.stamp.amount, 200);
  assert.ok(after.notes.some((x) => x.includes("この領収書にも登録番号 T1234567890123 を書いていません") && x.includes("第57条の5")));
  assert.ok(after.receipt.notes.some((x) => x.includes("No.7124")));
  assert.equal(after.no, "2027-01-001");                                   // 番号の付け方は変わらない
  assert.equal(issuer.registration_number, "T1234567890123");               // 渡した設定の値は書き換えない
  // 取引日 2026-12-26 は登録のある間・入金日 2027-01-10 は終わる日以後: 登録番号を書いたまま、取引日で決めたと知らせる
  const before = G.ledgerReceipt(lg, "2026-12-020", { doc_no: "ym", doc_no_state: null, issuer, reg_end: "2027-01-01" });
  assert.equal(before.receipt.issuer.registration_number, "T1234567890123"); assert.equal(before.registration.ended, false);
  assert.equal(before.receipt.tax_shown, true);
  assert.ok(before.notes.some((x) => x.includes("取引日 2026-12-26 は登録のある間")));
  // 暦に無い日・登録番号の無い人は何もしない
  const bad = G.ledgerReceipt(lg, "2027-01-001", { doc_no: "ym", doc_no_state: null, issuer, reg_end: "2027-02-30" });
  assert.equal(bad.receipt.issuer.registration_number, "T1234567890123"); assert.ok(!bad.notes.some((x) => x.includes("登録が終わる日")));
  const none = G.ledgerReceipt(lg, "2027-01-001", { doc_no: "ym", doc_no_state: null, issuer: { name: "見本" }, reg_end: "2027-01-01" });
  assert.equal(none.registration.ended, false); assert.ok(!none.notes.some((x) => x.includes("登録が終わる日")));
  // 前の版の台帳で取引日の無い行は、入金日で決める(登録番号を書きすぎない側)
  let old = G.ledgerAdd(null, [{ kind: "invoice", no: "2027-01-099", date: "", buyer: "C", site: "D", total: 11000, amount: 11000, due: "" }], "").ledger;
  old = G.ledgerSetPaid(old, "2027-01-099", "2027-01-15", "2027-01-20").ledger;
  const o = G.ledgerReceipt(old, "2027-01-099", { doc_no: "", issuer, reg_end: "2027-01-01" });
  assert.equal(o.receipt.issuer.registration_number, ""); assert.ok(o.notes.some((x) => x.includes("取引日 2027-01-15")));
  assert.equal(G.VERSION, "0.27.0");
});
t("0.27.0 支払いの条件が長い時(翌々月末・請求日から61日以上)だけ確かめるよう知らせ、中身は変えない", () => {
  // 知らせる: 月末締め翌々月末払い
  const a = G.payTermsNotes("eom:2", "2027-01-05");
  assert.equal(a.length, 3);
  assert.ok(a[0].includes("月末締め翌々月末払い") && a[0].includes("2027-03-31") && a[0].includes(" 85 日後"));
  assert.ok(a[1].includes("60日以内") && a[1].includes("2か月以内") && a[1].includes("第4条"));
  assert.ok(a[2].includes("判断しません"));
  // 知らせない: 月末締め翌月末(大の月で61日でも、毎月の締めは2か月以内の運用)・翌月払い・60日まで・なし・読めない
  assert.equal(G.dueDate("2026-12-01", "eom:1"), "2027-01-31");
  ["eom:0", "eom:1", "nm:25", "days:30", "days:60", "", "eom:3", "days:121", null].forEach((r) => assert.deepEqual(G.payTermsNotes(r, "2026-12-01"), [], String(r)));
  // 読み込んだ設定の 61日以上(画面の選択肢には無い)も知らせる
  const d = G.payTermsNotes("days:90", "2026-12-01");
  assert.ok(d.length === 3 && d[0].includes("請求日から90日以内") && d[0].includes(" 90 日後"));
  // 暦に無い日は知らせない(期限も出ない)
  assert.deepEqual(G.payTermsNotes("eom:2", "2026-02-30"), []);
  // 請求書に入る。金額・期限・検査は前と同じ
  const est = G.fromMemo({ site: "見本 現場", date: "2027-01-05", memo: "クロス張替え 10㎡ @1200" }, ISSUER, { buyer: "見本 様" });
  const base = G.makeInvoice(est.estimate, ISSUER, { buyer: "見本 様", pay_terms: "eom:1" });
  const long = G.makeInvoice(est.estimate, ISSUER, { buyer: "見本 様", pay_terms: "eom:2" });
  assert.deepEqual(base.pay_terms_notes, []);
  assert.equal(long.pay_terms_notes.length, 3);
  assert.equal(long.due_date, "2027-03-31"); assert.equal(long.grand_total, base.grand_total); assert.equal(long.check.ok, base.check.ok);
  assert.deepEqual(G.makeInvoice(est.estimate, ISSUER, { buyer: "見本 様" }).pay_terms_notes, []);
  assert.equal(G.LONG_TERMS_DAYS, 60);
});
t("README の一番上の見本: ページの見本ボタンと同じメモで、表の数字がこのページの計算と同じ", () => {
  const fs = require("node:fs"), path = require("node:path");
  const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
  const readme = fs.readFileSync(path.join(here, "..", "README.md"), "utf8");
  const app = fs.readFileSync(path.join(here, "..", "app.html"), "utf8");
  const m = readme.match(/<!-- 見本のメモ -->\r?\n```\r?\n([\s\S]*?)\r?\n```/);
  assert.ok(m, "README に見本のメモの欄がない");
  const memo = m[1].replace(/\r/g, "");
  // ページの「見本で3つの書類を作る」が入れるメモと1文字まで同じ
  const s = app.match(/function fillSample\(\) \{[\s\S]*?\$\("memo"\)\.value = "([^"]*)"/);
  assert.ok(s, "app.html の fillSample が見つからない");
  assert.equal(memo, s[1].replace(/\\n/g, "\n"));
  assert.ok(readme.indexOf("<!-- 見本のメモ -->") < readme.indexOf("## In English"), "見本は README の上の方に置く");
  const out = G.fromMemo({ site: "見本 山田様邸 2階", date: "2026-12-19", memo }, ISSUER, { buyer: "見本 山田 太郎 様" });
  assert.equal(out.invoice.check.ok, true);
  assert.equal(out.invoice.invoice.items.length, 4);
  assert.deepEqual(out.report.notes, ["雨で午前は資材の搬入だけ"]);
  const yen = (v) => v.toLocaleString("en-US") + "円";
  const t10 = out.estimate.totals.find((x) => x.rate === 10), t8 = out.estimate.totals.find((x) => x.rate === 8);
  const r = readme.slice(readme.indexOf("<!-- 見本の結果 -->"));
  assert.ok(r.includes(`| 10% | ${yen(t10.amount)} | ${yen(t10.tax)} |`), "README の 10% の行が計算と違う");
  assert.ok(r.includes(`| 8%(※の行) | ${yen(t8.amount)} | ${yen(t8.tax)} |`), "README の 8% の行が計算と違う");
  assert.ok(r.includes(`| **ご請求金額(税込)** | **${yen(out.invoice.grand_total)}** | |`), "README の合計が計算と違う");
  assert.ok(fs.existsSync(path.join(here, "..", "docs", "sample-invoice.png")), "見本の画像がない");
});
console.log(`genba tests ok: ${n}`);
