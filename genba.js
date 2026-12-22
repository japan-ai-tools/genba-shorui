/* 現場の書類(genba-shorui)の中心: 現場のメモ → 日報 → 見積 → 請求書(適格請求書)。
   通信しない・標準の部品だけ。請求書の検査は jp-invoice-check と同じ決まり(JPInvoice)を使う。MIT・nexus-tools */
(function (root) {
  "use strict";
  var VERSION = "0.27.0";
  var MAX_ITEMS = 300;              // 1つの書類の品目の上限(大きすぎる入力で固まらないため)
  var MAX_YEN = 100000000000;       // 1行の金額の上限 1,000億円(打ち間違いを止める)
  var J = root.JPInvoice || (typeof require === "function" ? require("./jpinvoice_core.js") : null);

  function nfkc(s) { return String(s == null ? "" : s).normalize("NFKC"); }
  function err(m) { var e = new Error(m); e.ja = true; return e; }

  // 単位(よく使うもの)。数字の直後に来たら単位として読む
  var UNITS = ["m2", "m²", "㎡", "平米", "m3", "㎥", "m", "メートル", "本", "枚", "箇所", "ヶ所", "か所", "カ所", "個", "台", "式", "人工", "人", "日", "時間", "h", "kg", "t", "袋", "缶", "巻", "セット", "組", "坪", "回", "件", "缶"];
  var UNIT_NORMAL = {"m2": "㎡", "m²": "㎡", "平米": "㎡", "m3": "㎥", "メートル": "m", "ヶ所": "箇所", "か所": "箇所", "カ所": "箇所", "h": "時間"};

  // 数量は小数2桁まで(12.5㎡ など)。内部は100倍した整数で持ち、丸めの誤差を出さない
  function parseQty(s) {
    var t = nfkc(s).replace(/,/g, "").trim();
    if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
    var p = t.split("."), frac = (p[1] || "").padEnd(2, "0");
    return parseInt(p[0], 10) * 100 + parseInt(frac || "0", 10);
  }
  function parseYen(s) {
    var t = nfkc(s).replace(/[,円¥\\\s]/g, "");
    var m = /^(\d+)(万)?$/.exec(t);
    if (!m) return null;
    var v = parseInt(m[1], 10) * (m[2] ? 10000 : 1);
    return Number.isSafeInteger(v) ? v : null;
  }
  function qtyText(q100) { var i = Math.floor(q100 / 100), f = q100 % 100; return f ? i + "." + String(f).padStart(2, "0").replace(/0$/, "") : String(i); }

  // 1行の金額 = 数量 × 単価。円未満は切り捨て(小数の数量のときだけ起きる)
  function lineAmount(item) {
    var v = Math.floor(item.qty100 * item.unit_price / 100);
    if (!Number.isSafeInteger(v) || v > MAX_YEN) throw err("「" + item.description + "」の金額が大きすぎます(1行 " + MAX_YEN.toLocaleString("ja-JP") + "円まで)。");
    return v;
  }

  // メモの1行を品目に読む。例: 「クロス張替え 12.5㎡ @1,200」「解体 1式 3万円」「養生 2日 × 8000」
  // 数量と単価が読めない行は品目にせず、日報の「作業の記録」に残す(勝手に値段を作らない)
  var UNIT_RE = UNITS.slice().sort(function (a, b) { return b.length - a.length; }).map(function (u) { return u.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }).join("|");
  var LINE_RE = new RegExp("^(.+?)[\\s ]+(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s*(" + UNIT_RE + ")\\s*(?:[@×xX*]|単価)\\s*([\\d,]+(?:万)?)\\s*円?\\s*$");
  var LINE_RE2 = new RegExp("^(.+?)[\\s ]+(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s*(" + UNIT_RE + ")\\s+([\\d,]+(?:万)?)\\s*円\\s*$");
  // 見積の内訳(改正建設業法 2025-12-12 全面施行: 材料費・労務費・法定福利費などの内訳を明示した見積は努力義務)。
  // 行の頭か終わりに [材料] [労務] [法定福利] [安全] [建退共] を書くと、その区分で集計する。「人工」は労務費とみなす
  var CATEGORIES = ["材料費", "労務費", "法定福利費", "安全衛生経費", "建退共掛金", "その他", "値引き"];
  var CAT_TAG = {"材料": "材料費", "材料費": "材料費", "材": "材料費", "労務": "労務費", "労務費": "労務費", "法定福利": "法定福利費", "法定福利費": "法定福利費", "福利": "法定福利費",
    "安全": "安全衛生経費", "安全衛生": "安全衛生経費", "安全衛生経費": "安全衛生経費", "建退共": "建退共掛金", "建退共掛金": "建退共掛金", "その他": "その他", "経費": "その他"};
  var CAT_RE = /[\[【]\s*(材料費|材料|材|労務費|労務|法定福利費|法定福利|福利|安全衛生経費|安全衛生|安全|建退共掛金|建退共|その他|経費)\s*[\]】]/;
  function parseLine(line) {
    var t = nfkc(line).trim();
    if (!t) return null;
    var cm = CAT_RE.exec(t), category = cm ? CAT_TAG[cm[1]] : null;
    if (cm) t = t.replace(CAT_RE, " ").replace(/\s+/g, " ").trim();
    var reduced = /※|軽減/.test(t);
    t = t.replace(/※|\(軽減\)|軽減/g, "").trim();
    if (PAID_WORD.test(t)) return parsePaid(t, nfkc(line).trim());
    if (DISCOUNT_WORD.test(t)) {
      // 0.9.0 値引きの行。値引きの語がある行は、読めても読めなくても「足す」品目にはしない(値引きが請求に足される事故を防ぐ)
      var qm = LINE_RE.exec(t) || LINE_RE2.exec(t), dm = null, dv = null;
      if (qm) {   // 「値引き 2個 @500」= 数量 × 単価(円未満切り捨て)を引く
        var dq = parseQty(qm[2]), dp = parseYen(qm[4]);
        if (dq != null && dp != null) { dm = [t, qm[1]]; dv = Math.floor(dq * dp / 100); }
      } else {
        dm = DISCOUNT_RE.exec(t);
        if (dm && /[@×xX*]$/.test(dm[1].trim())) dm = null;
        dv = dm ? parseYen(dm[2]) : null;
      }
      if (!dm || dv == null || dv === 0) return {note: nfkc(line).trim()};
      return {item: {description: dm[1].trim(), qty100: 100, unit: "式", unit_price: -dv, rate: reduced ? 8 : 10, reduced: reduced, category: "値引き", discount: true}};
    }
    var pm = PCT_RE.exec(t);
    if (pm) {
      var bp = parsePct(pm[3]);
      if (bp == null) return {note: nfkc(line).trim()};
      var pc = category || pctCategory(pm[1]);
      var pit = {description: pm[1].trim(), qty100: 100, unit: "式", unit_price: 0, rate: reduced ? 8 : 10, reduced: reduced, pct: {base: pm[2], bp: bp}};
      if (pc) pit.category = pc;
      return {item: pit};
    }
    var m = LINE_RE.exec(t) || LINE_RE2.exec(t);
    if (!m) return {note: nfkc(line).trim()};
    var qty = parseQty(m[2]), price = parseYen(m[4]);
    if (qty == null || price == null || qty === 0) return {note: nfkc(line).trim()};
    var unit = UNIT_NORMAL[m[3]] || m[3];
    if (!category && unit === "人工") category = "労務費";
    var it = {description: m[1].trim(), qty100: qty, unit: unit, unit_price: price, rate: reduced ? 8 : 10, reduced: reduced};
    if (category) it.category = category;
    return {item: it};
  }

  // 0.10.0 受け取り済みのお金: 「着手金 10万円 受領済み」「前受金 50,000円」「内金 1式 30000円」。
  // 品名に 着手金・前受金・前払金・内金・前金・既入金・入金済・受領済 のどれかがある行は、読めても読めなくても「足す」品目にしない
  // (前の版では「着手金 1式 100000円」が品目として請求に足され、消費税までかかっていた)。
  // 金額は受け取った税込の額として扱い、請求書で「税込の合計 − 受け取り済み = 今回のご請求額」にする。消費税の計算(税率ごとの合計)は変えない。
  // 金額が1つに決まらない行(数字が2つ以上・数字が無い)は作業の記録に残す(値段を作らない)。「室内金物」「前金具」は対象外
  var PAID_WORD = /着手金|前受け?金|前払い?金|(?<!室)内金(?![物具属])|(?<!手)前金(?![物具属])|既入金|入金済|受領済|受取済|受け取り済/;
  function parsePaid(t, raw) {
    var desc = t.replace(/[\s ]*\(?\s*(?:受領済み?|入金済み?|受取済み?|受け取り済み?)\s*\)?[\s ]*$/, "").trim(), amount = null;
    var qm = LINE_RE.exec(desc) || LINE_RE2.exec(desc), label = desc;
    if (qm) {
      var q = parseQty(qm[2]), pr = parseYen(qm[4]);
      if (q != null && pr != null) { amount = Math.floor(q * pr / 100); label = qm[1].trim(); }
    } else {
      var nums = desc.match(/\d[\d,]*(?:\.\d+)?\s*万?/g) || [];
      if (nums.length === 1) {
        amount = parseYen(nums[0]);
        label = desc.replace(/[\s ]*(?:-|‐|−|▲|△)?\s*\d[\d,]*(?:\.\d+)?\s*万?\s*円?[\s ]*/, " ").trim() || "受け取り済み";
      }
    }
    if (amount == null || amount <= 0 || amount > MAX_YEN) return {note: raw};
    return {paid: {description: label, amount: amount}};
  }

  // 0.8.0 率で書く行: 「法定福利費相当額 労務費の15.5%」「安全衛生経費 小計の2%」。
  // 率は使う人が決めた値(NEXUS は率を決めない・判断しない)。元になる金額は同じメモの品目の合計(率の行どうしは足さない)。
  // 金額は 元の合計 × 率 の円未満切り捨て。元が0円の時は品目にせず作業の記録に残す(値段を作らない)
  var PCT_BASES = ["労務費", "材料費", "小計"];
  var PCT_RE = /^(.+?)[\s ]*(労務費|材料費|小計)\s*(?:の|×|x|X|\*)?\s*(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|パーセント)$/;
  function parsePct(s) {
    var p = String(s).split("."), bp = parseInt(p[0], 10) * 100 + parseInt(((p[1] || "") + "00").slice(0, 2), 10);
    return bp > 0 && bp <= 10000 ? bp : null;
  }
  function pctText(bp) { return qtyText(bp) + "%"; }
  function pctCategory(desc) {
    var d = nfkc(desc);
    if (/法定福利/.test(d)) return "法定福利費";
    if (/安全/.test(d)) return "安全衛生経費";
    if (/建退共/.test(d)) return "建退共掛金";
    return null;
  }
  // 0.9.0 値引き: 「出精値引き -3,000円」「値引き ▲1万」「端数値引き 1式 500円」。品名に 値引・割引・出精 のどれかがある行。
  // 金額はマイナスの1式の品目にし、同じ税率の合計から引く(税率ごとに引くので、消費税も値引き後の額で1回だけ計算する)。
  // 軽減税率(8%)の品目の値引きは行に「※」か「軽減」を付ける。値引きは率の行の元(労務費・小計など)に入れない。
  // 値引きがその税率の品目の合計より大きい時は、品目にせず作業の記録に残す(マイナスの請求書を作らない)
  var DISCOUNT_WORD = /値引|割引|出精/;
  var DISCOUNT_RE = /^(.+?)[\s ]*(?:1\s*式\s*)?(?:-|‐|−|―|ー|▲|△|マイナス)?\s*([\d,]+(?:万)?)\s*円?$/;
  function resolveDiscounts(items, notes) {
    var pos = {}, neg = {};
    items.forEach(function (it) { var k = it.rate, a = lineAmount(it); if (it.discount) neg[k] = (neg[k] || 0) - a; else pos[k] = (pos[k] || 0) + a; });
    return items.filter(function (it) {
      if (!it.discount || neg[it.rate] <= (pos[it.rate] || 0)) return true;
      notes.push(it.description + " " + (-it.unit_price).toLocaleString("ja-JP") + "円(値引きが " + it.rate + "% の品目の合計 " + (pos[it.rate] || 0).toLocaleString("ja-JP") + "円 より大きいため金額にしていません)");
      return false;
    });
  }

  function resolvePct(items, notes) {
    var plain = items.filter(function (it) { return !it.pct && !it.discount; }), out = [];
    items.forEach(function (it) {
      if (!it.pct) { out.push(it); return; }
      var base = plain.filter(function (x) { return it.pct.base === "小計" || (x.category || (x.unit === "人工" ? "労務費" : "")) === it.pct.base; })
        .reduce(function (s, x) { return s + lineAmount(x); }, 0);
      var label = it.description + " " + it.pct.base + "の" + pctText(it.pct.bp);
      if (!base) { notes.push(label + "(元になる" + it.pct.base + "の品目がないため金額にしていません)"); return; }
      var amount = Math.floor(base * it.pct.bp / 10000);
      if (!amount) { notes.push(label + "(1円未満になるため金額にしていません)"); return; }
      it.unit_price = amount;
      it.pct = {base: it.pct.base, bp: it.pct.bp, base_amount: base};
      it.description = it.description + "(" + it.pct.base + " " + base.toLocaleString("ja-JP") + "円 × " + pctText(it.pct.bp) + ")";
      out.push(it);
    });
    return out;
  }

  function parseMemo(text) {
    var lines = nfkc(text).split(/\r?\n/), items = [], notes = [], payments = [];
    lines.forEach(function (l) {
      var r = parseLine(l);
      if (!r) return;
      if (r.item) items.push(r.item); else if (r.paid) payments.push(r.paid); else notes.push(r.note);
    });
    if (items.length > MAX_ITEMS) throw err("品目が多すぎます(" + items.length + "件)。1つの書類は " + MAX_ITEMS + " 件までです。");
    items = resolveDiscounts(resolvePct(items, notes), notes);
    if (items.length > MAX_ITEMS) throw err("品目が多すぎます(" + items.length + "件)。1つの書類は " + MAX_ITEMS + " 件までです。");
    return {items: items, notes: notes, payments: payments};
  }

  // ---- 日報 ----
  function makeReport(input) {
    input = input || {};
    var site = nfkc(input.site).trim();
    if (!site) throw err("現場名を入れてください。");
    var date = nfkc(input.date).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + "T00:00:00Z")) || new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) throw err("日付は 2026-11-16 の形で、暦にある日を入れてください。");
    var memo = parseMemo(input.memo || "");
    var workers = (input.workers || []).map(function (w) {
      var name = nfkc(w.name).trim(), h = parseQty(w.hours == null ? "" : String(w.hours));
      if (!name) throw err("作業した人の名前が空です。");
      if (h == null || h > 2400) throw err(name + " さんの作業時間は 0〜24 の数で入れてください(例: 8 や 7.5)。");
      return {name: name, hours100: h};
    });
    return {kind: "report", site: site, date: date, weather: nfkc(input.weather).trim(), workers: workers,
      notes: memo.notes, items: memo.items, payments: memo.payments, photos: (input.photos || []).map(function (p) { return nfkc(p).trim(); }).filter(Boolean)};
  }

  // ---- 見積(日報の品目をそのまま流す。打ち直さない) ----
  function makeEstimate(report, opts) {
    opts = opts || {};
    var items = (report.items || []).map(function (it) {
      var c = {description: it.description, qty100: it.qty100, unit: it.unit, unit_price: it.unit_price, rate: it.rate, reduced: !!it.reduced, category: it.category || "その他"};
      if (it.discount) c.discount = true;
      c.amount = lineAmount(c);
      return c;
    });
    if (!items.length) throw err("見積にする品目がありません。メモに「品名 数量単位 @単価」の行を書いてください(例: クロス張替え 12㎡ @1200)。");
    var est = {kind: "estimate", site: report.site, date: opts.date || report.date, buyer: nfkc(opts.buyer).trim(),
      valid_days: opts.valid_days || 30, price_basis: "exclusive", rounding: opts.rounding || "floor", items: items};
    est.totals = totalsByRate(items, est.price_basis, est.rounding);
    est.five_items = FIVE_MODES[opts.five_items] ? opts.five_items : "";
    est.breakdown = breakdown(items, est.five_items);
    est.notices = breakdownNotices(est.breakdown, items);
    est.payments = (report.payments || []).map(function (p) { return {description: p.description, amount: p.amount}; });
    if (est.payments.length) est.notices.push({code: "I_PAYMENT_ON_INVOICE", message_ja: "受け取り済みのお金(" + est.payments.map(function (p) { return p.description + " " + p.amount.toLocaleString("ja-JP") + "円"; }).join("、") + ")は見積の金額に入れていません。請求書で税込の合計から差し引きます(消費税は品目の税率ごとの合計で計算し、受け取り済みの額では計算し直しません)。"});
    return est;
  }

  // 区分ごとの税抜の合計(書いた区分だけ。0円の区分は出さない)
  // 0.7.0: five_items を "zero" か "fuka" にすると、公共工事の見積内訳書の5項目のうち書いていない項目も表に並べ、
  // 「0円」(和歌山県の Q&A の書き方)か「計上不可」(福島県の書き方)と書く。合計の金額は変えない。どちらにするかは使う人が出す先の決まりで選ぶ
  var FIVE_ITEMS = ["労務費", "材料費", "法定福利費", "安全衛生経費", "建退共掛金"];
  var FIVE_MODES = {zero: "0円", fuka: "計上不可"};
  function breakdown(items, five) {
    var sums = {};
    items.forEach(function (it) { var k = it.category || "その他"; sums[k] = (sums[k] || 0) + it.amount; });
    var out = CATEGORIES.filter(function (k) { return sums[k] != null || (FIVE_MODES[five] && FIVE_ITEMS.indexOf(k) >= 0); }).map(function (k) {
      if (sums[k] != null) return {category: k, amount: sums[k]};
      return {category: k, amount: 0, filled: five, text: FIVE_MODES[five]};   // 書いていない項目: 金額は0のまま、表には選んだ書き方
    });
    return out;
  }
  function breakdownText(b) { return b.filled ? b.text : b.amount.toLocaleString("ja-JP") + "円"; }
  // お知らせ(止めない)。法律の判断はしない。内訳を書くかは使う人が決める
  function breakdownNotices(bd, items) {
    var has = {}, out = [], filled = [];
    bd.forEach(function (b) { if (b.filled) filled.push(b.category); else has[b.category] = true; });
    if (!has["労務費"]) out.push({code: "I_LABOR_NOT_SHOWN", message_ja: "労務費の内訳がありません。改正建設業法(2025-12-12 全面施行)で、材料費・労務費などの内訳を明示した見積は努力義務です。行に [労務] を付けるか、単位を「人工」にすると分けて出します。"});
    if (has["労務費"] && !has["法定福利費"]) out.push({code: "I_WELFARE_NOT_SHOWN", message_ja: "法定福利費(一人親方は「法定福利費相当額」)の行がありません。見積の内訳に入れる経費の1つです。入れる場合は行に [法定福利] を付けるか、「法定福利費相当額 労務費の○%」と率で書いてください(率は自分で決めた値。このページは率を決めません)。"});
    var days = (items || []).filter(function (it) { return it.unit === "人工"; });
    if (days.length) {
      var shown = days.slice(0, 5).map(function (it) { return it.description + " " + it.unit_price.toLocaleString("ja-JP") + "円"; }).join("、") + (days.length > 5 ? " ほか" + (days.length - 5) + "行" : "");
      out.push({code: "I_LABOR_DAY_RATE", message_ja: "1人工あたりの単価: " + shown + "。公共工事設計労務単価(国土交通省・令和8年3月から適用・8時間あたり)は、事業主が負担する必要経費(法定福利費の事業主負担分・安全管理費など)を含まない値で、それを加えた参考値は括弧書きで別に示されています。単価を比べるときは、どちらの値と比べているかを確かめてください(このアプリは金額の妥当さを判断しません)。"});
    }
    if (filled.length && !(has["労務費"] && has["法定福利費"])) out.push({code: "I_FIVE_ITEMS_FILLED", message_ja: "書いていない項目(" + filled.join("・") + ")を、内訳の表に「" + FIVE_MODES[bd.filter(function (b) { return b.filled; })[0].filled] + "」と書きました。金額の合計は変えていません。労務費・法定福利費の行がある時は、行に [労務] [法定福利] を付けて分けてください。書き方は出す先の決まりで確かめてください(このアプリは発注者ごとの決まりは判断しません)。"});
    // 0.6.1(0.6.2 で和歌山県の「0」と建退共の注記): 労務費と法定福利費まで分けている人にだけ、公共工事で求められる5項目の残りを知らせる(止めない・発注者ごとの決まりは判断しない)
    if (has["労務費"] && has["法定福利費"]) {
      var five = ["労務費", "材料費", "法定福利費", "安全衛生経費", "建退共掛金"], miss = five.filter(function (k) { return !has[k]; });
      if (miss.length && filled.length) out.push({code: "I_FIVE_ITEMS_FILLED", message_ja: "書いていない項目(" + filled.join("・") + ")を、内訳の表に「" + FIVE_MODES[bd.filter(function (b) { return b.filled; })[0].filled] + "」と書きました。金額の合計は変えていません。この書き方でよいかは出す先の決まり(入札の公告・Q&A など)で確かめてください(福島県は「計上不可」などと書ける、和歌山県の入札の Q&A は空欄にせず「0」と書く)。建退共掛金は、元請などが証紙の交付の事務を引き受けている場合は計上しないことがあります(国土交通省「労務費に関する基準」の運用方針)。このアプリは発注者ごとの決まりは判断しません。"});
      else if (miss.length) out.push({code: "I_PUBLIC_FIVE_ITEMS", message_ja: "公共工事の見積内訳書では、労務費・材料費・法定福利費・安全衛生経費・建退共掛金の5項目をすべて書くよう求める発注者があります(例: 福島県は令和8年6月1日以降に入札公告する県の工事で、書いていない内訳書は原則無効。出せない項目は「計上不可」などと書く。和歌山県の入札の Q&A は、該当がない経費は空欄にせず「0」と書く)。書き方は出す先の決まりに合わせてください。建退共掛金は、元請などが証紙の交付の事務を引き受けている場合は計上しないことがあります(国土交通省「労務費に関する基準」の運用方針)。この見積に無い項目: " + miss.join("・") + "。民間の工事で書くかは使う人が決めます(このアプリは発注者ごとの決まりは判断しません)。"});
    }
    return out;
  }

  // 税率ごとに合計してから1回だけ端数処理する(品目ごとに丸めない)
  function totalsByRate(items, basis, rounding) {
    var sums = {};
    items.forEach(function (it) { sums[it.rate] = (sums[it.rate] || 0) + it.amount; });
    return Object.keys(sums).map(Number).sort(function (a, b) { return b - a; }).map(function (rate) {
      return {rate: rate, amount: sums[rate], tax: J.expectedTax(sums[rate], rate, basis, rounding)};
    });
  }

  // ---- 請求書(適格請求書)。作ったら jp-invoice-check と同じ決まりで検査して返す ----
  // ---- 0.11.0 支払いの条件(お支払期限)。請求書の日付から暦で数える。土日祝の扱い・決め方は相手との約束で、このページは判断しない ----
  // 決まりの書き方: "" なし / "eom:0" 当月末 / "eom:1" 月末締め翌月末 / "eom:2" 月末締め翌々月末 / "nm:D" 翌月D日(1〜28) / "days:N" 請求日からN日(1〜120)
  function parseTerms(rule) {
    var m = /^(eom|nm|days):(\d{1,3})$/.exec(String(rule == null ? "" : rule).trim());
    if (!m) return null;
    var k = m[1], v = +m[2];
    if ((k === "eom" && v > 2) || (k === "nm" && (v < 1 || v > 28)) || (k === "days" && (v < 1 || v > 120))) return null;
    return {kind: k, n: v};
  }
  function termsLabel(rule) {
    var t = parseTerms(rule);
    if (!t) return "";
    if (t.kind === "eom") return ["当月末払い", "月末締め翌月末払い", "月末締め翌々月末払い"][t.n];
    if (t.kind === "nm") return "月末締め翌月" + t.n + "日払い";
    return "請求日から" + t.n + "日以内";
  }
  function ymd(y, m, d) { var x = new Date(Date.UTC(y, m, d)); return x.toISOString().slice(0, 10); }
  function dueDate(date, rule) {
    var t = parseTerms(rule), m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
    if (!t || !m) return "";
    var y = +m[1], mo = +m[2] - 1, d = +m[3];
    if (ymd(y, mo, d) !== m[0]) return "";                      // 暦に無い日(2026-13-01 など)は出さない
    if (t.kind === "eom") return ymd(y, mo + t.n + 1, 0);     // 0日 = 前の月の末日(うるう年も暦どおり)
    if (t.kind === "nm") return ymd(y, mo + 1, t.n);
    return ymd(y, mo, d + t.n);
  }
  // 0.27.0 支払いの条件が長い時の知らせ(法の判断はしない)。フリーランス・事業者間取引適正化等法 第4条は、従業員を使う発注者に、
  // 従業員のいない受託者への報酬を「給付を受け取った日から60日以内」に払う期日を決めさせる。毎月の締めは「2か月以内」として運用される
  // (月末締め翌月末払いは可)。なので知らせるのは「月末締め翌々月末」と「請求日から61日以上」だけ。請求書の中身・期限は変えない
  var LONG_TERMS_DAYS = 60;
  function payTermsNotes(rule, date) {
    var t = parseTerms(rule), due = dueDate(date, rule);
    if (!t || !due) return [];
    var long = (t.kind === "eom" && t.n >= 2) || (t.kind === "days" && t.n > LONG_TERMS_DAYS);
    if (!long) return [];
    var days = Math.round((Date.parse(due + "T00:00:00Z") - Date.parse(String(date) + "T00:00:00Z")) / 86400000);
    return ["支払いの条件「" + termsLabel(rule) + "」では、お支払期限(" + due + ")が請求書の日付から " + days + " 日後です。",
      "従業員を使う発注者から、従業員のいない一人親方などへの仕事の発注では、発注者が、仕事の成果を受け取った日から60日以内(毎月の締めなら2か月以内)に払う期日を決める決まりがあります(フリーランス・事業者間取引適正化等法 第4条)。成果を渡した日は請求書の日付より前のことが多いので、実際はもっと長くなります。",
      "相手と自分がこの決まりに当たるか・この条件でよいかは、このページでは判断しません。請求書はこの条件のまま作っています。迷う時は、相手と条件を確かめるか、「フリーランス・トラブル110番」などの相談窓口へ。"];
  }
  var TERMS = ["", "eom:0", "eom:1", "eom:2", "nm:5", "nm:10", "nm:15", "nm:20", "nm:25", "days:7", "days:10", "days:14", "days:30", "days:45", "days:60"];

  function makeInvoice(estimate, issuer, opts) {
    opts = opts || {};
    issuer = issuer || {};
    var inv = {
      issuer: {name: nfkc(issuer.name).trim(), registration_number: nfkc(issuer.registration_number).replace(/[\s\-‐−ー―]/g, "").toUpperCase()},
      buyer: {name: nfkc(opts.buyer || estimate.buyer).trim()},
      date: opts.date || estimate.date,
      price_basis: estimate.price_basis, rounding: estimate.rounding,
      items: estimate.items.map(function (it) { return {description: it.discount ? it.description : it.description + "(" + qtyText(it.qty100) + it.unit + " × " + it.unit_price.toLocaleString("ja-JP") + "円)", amount: it.amount, rate: it.rate, reduced: it.reduced}; }),
      totals: estimate.totals.map(function (t) { return {rate: t.rate, amount: t.amount, tax: t.tax}; })
    };
    // 0.25.0 自分の登録が終わる日(取消の届出・登録の失効。個人事業者は多くが 1月1日)。その日以後の取引の請求書には登録番号を書かない
    var reg = registrationEnd(inv.issuer.registration_number, inv.date, opts.reg_end);
    if (reg.ended) inv.issuer.registration_number = "";
    var check = J.checkInvoice(inv, null, "issue");
    if (reg.ended) {   // 登録の無い人の請求書として作ったので、「登録番号がない」は直す所にしない(ほかの記載漏れはそのまま出す)
      check.errors = check.errors.filter(function (m) { return !/^E_REGNO_/.test(m.code); });
      check.warnings = check.warnings.filter(function (m) { return !/^W_REGNO_/.test(m.code); });
      check.ok = check.errors.length === 0;
    }
    var total = inv.totals.reduce(function (s, t) { return s + t.amount + t.tax; }, 0);
    // 0.10.0 受け取り済み(着手金など)を税込の合計から差し引く。合計より大きい時は差し引かずに知らせる(マイナスの請求書を作らない)
    var paid = (estimate.payments || []).slice(), paidTotal = paid.reduce(function (s, p) { return s + p.amount; }, 0), payNotes = [];
    if (paidTotal > total) {
      payNotes.push("受け取り済みのお金の合計 " + paidTotal.toLocaleString("ja-JP") + "円 が請求の税込の合計 " + total.toLocaleString("ja-JP") + "円 より大きいため、差し引いていません。金額を確かめてください。");
      paid = []; paidTotal = 0;
    }
    // 0.11.0 お支払期限(自社の設定の支払いの条件から)。決まりが無い・読めない時は出さない
    var terms = parseTerms(opts.pay_terms) ? String(opts.pay_terms).trim() : "";
    return {kind: "invoice", site: estimate.site, invoice: inv, check: check, grand_total: total, paid: paid, paid_total: paidTotal, balance_due: total - paidTotal, payment_notes: payNotes,
      pay_terms: terms, pay_terms_label: termsLabel(terms), due_date: dueDate(inv.date, terms), pay_terms_notes: payTermsNotes(terms, inv.date), registration: reg};
  }
  // 0.25.0 登録が終わる日と取引日を比べる。end が無い・暦に無い日・登録番号が無い時は何もしない(判断しない)
  var REG_SOON_DAYS = 31;
  function registrationEnd(regno, date, end) {
    end = nfkc(end == null ? "" : end).trim();
    var out = {end: "", ended: false, soon: false, removed: "", notes: []};
    if (!end || !isRealDate(end) || !regno || !isRealDate(date)) return out;
    out.end = end;
    var law = "登録の無い人が、適格請求書と間違われる書類を渡すことは禁じられています(消費税法 第57条の5・罰則あり)。";
    if (date >= end) {
      out.ended = true; out.removed = regno;
      out.notes.push("取引日 " + date + " は、自分の登録が終わる日(" + end + ")以後です。この請求書には登録番号 " + regno + " を書いていません(適格請求書ではない請求書になります)。" + law);
      out.notes.push("登録の無い人が消費税の分を値段に上乗せして請求すること自体は問題ないとされています(国税庁 インボイス Q&A)。値段の決め方はお客様と相談し、迷う時は税務署か税理士に確かめてください。このアプリは税の判断をしません。");
    } else {
      var days = Math.round((Date.parse(end + "T00:00:00Z") - Date.parse(date + "T00:00:00Z")) / 86400000);
      if (days <= REG_SOON_DAYS) {
        out.soon = true;
        out.notes.push("自分の登録は " + end + " に終わります(あと " + days + " 日)。この請求書(取引日 " + date + ")は登録のある間の取引なので登録番号を書いています。" + end + " 以後の取引の請求書から、このアプリは登録番号を書きません。");
      }
    }
    return out;
  }


  // ---- 0.12.0 領収書(お金を受け取った時に渡す)。請求書の「今回のご請求金額」をそのまま流す(打ち直さない) ----
  // 収入印紙の目安: 印紙税 第17号の1文書(売上代金に係る金銭の受取書)の税額(国税庁 タックスアンサー No.7105)。
  // 受取金額 5万円未満は非課税。消費税額等が区分記載されていれば、その額は記載金額に含めない(No.7124。第1号・第2号・第17号文書に限る。
  // 免税事業者はこの扱いが無い)。1,000万円を超える額は表を持たず「国税庁の表で確かめる」と出す(作った値を出さない)。
  // このアプリは印紙を貼るかを判断しない(営業に関しない受取書・電子で渡す場合などの扱いは使う人が確かめる)
  var STAMP_TABLE = [[1000000, 200], [2000000, 400], [3000000, 600], [5000000, 1000], [10000000, 2000]];
  function stampDuty(base) {
    base = Number(base);
    if (!isFinite(base) || base < 0) return {needed: false, amount: 0, known: true};
    if (base < 50000) return {needed: false, amount: 0, known: true};
    for (var i = 0; i < STAMP_TABLE.length; i++) if (base <= STAMP_TABLE[i][0]) return {needed: true, amount: STAMP_TABLE[i][1], known: true};
    return {needed: true, amount: null, known: false};
  }
  var REGNO_RE = /^T\d{13}$/;
  function makeReceipt(invOut, opts) {
    opts = opts || {};
    var inv = invOut.invoice, amount = invOut.balance_due == null ? invOut.grand_total : invOut.balance_due;
    // 税率ごとの内訳を書けるのは、請求の全額を受け取った時だけ(着手金などを差し引いた残りは、税率ごとに分けられないので書かない)
    var full = !invOut.paid_total;
    return receiptOf({amount: amount, date: opts.date || inv.date, buyer: inv.buyer.name, site: invOut.site, issuer: inv.issuer, proviso: opts.proviso,
      by_rate: full ? inv.totals : [], full: full});
  }
  // 0.17.0 領収書の中身を作る(請求書の下書きから・台帳の請求書の行から、の両方で同じ決まり)
  function receiptOf(a) {
    var amount = a.amount, issuer = a.issuer || {name: "", registration_number: ""};
    var date = nfkc(a.date).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date + "T00:00:00Z")) || new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) throw err("領収書の日付は 2026-12-09 の形で、暦にある日を入れてください。");
    var proviso = nfkc(a.proviso).trim().slice(0, 60) || ((a.site || "") + " 工事代金として");
    var registered = REGNO_RE.test(issuer.registration_number || "");
    var full = !!a.full;
    var byRate = full ? (a.by_rate || []).map(function (t) { return {rate: t.rate, amount: t.amount, tax: t.tax}; }) : [];
    var taxShown = full && registered && byRate.length > 0;
    var base = taxShown ? byRate.reduce(function (s, t) { return s + t.amount; }, 0) : amount;
    var st = stampDuty(base), notes = [];
    if (!amount) notes.push("受け取る金額が0円です。領収書の金額を確かめてください。");
    if (!full) notes.push("着手金など受け取り済みのお金を差し引いた残り(" + amount.toLocaleString("ja-JP") + "円)の領収書です。税率ごとの内訳は書いていません。受け取り済みのお金の領収書は、受け取った時に別に出してください。");
    if (full && !byRate.length && a.no_rates_note) notes.push(a.no_rates_note);
    if (st.needed && st.known) notes.push("収入印紙の目安: 記載金額 " + base.toLocaleString("ja-JP") + "円" + (taxShown ? "(税率ごとの消費税を分けて書いているので税抜の額)" : "(税込の額)") + " → " + st.amount.toLocaleString("ja-JP") + "円の印紙(印紙税 第17号の1文書・国税庁 No.7105)。紙で渡す時は、印紙を貼って消印をしてください。");
    else if (st.needed) notes.push("記載金額が1,000万円を超えています。収入印紙の額は国税庁の印紙税額一覧表(No.7141)で確かめてください。");
    else notes.push("記載金額 " + base.toLocaleString("ja-JP") + "円" + (taxShown ? "(税抜)" : "(税込)") + " は5万円未満なので、印紙税はかかりません(国税庁 No.7105)。");
    if (!registered && amount >= 50000) notes.push("登録番号が無い(免税事業者の)時は、消費税を分けて書いても記載金額は税込の額です(国税庁 No.7124)。");
    notes.push("印紙を貼るかの最後の判断は使う人です(営業に関しない受取書は非課税など、例外があります)。このアプリは判断しません。");
    return {kind: "receipt", site: a.site, date: date, buyer: a.buyer, issuer: issuer, amount: amount, proviso: proviso,
      by_rate: byRate, tax_shown: taxShown, stamp_base: base, stamp: st, notes: notes};
  }

  // ---- 話した文を行に分ける(0.5.0・戦略 0h「話すだけで日報・見積」) ----
  // スマホのキーボードの音声入力で話すと「クロス張り替え12.5平米単価1200円次養生一式8000円」のように
  // 1続きの文になる。それを「1行に1つ」のメモに直す。このページ自体は音声を扱わない(声は OS のキーボードが文字にする)。
  // 読めない所は書き換えず、そのまま「作業の記録」に残る(値段を作らない)。
  var KNUM = {"〇": 0, "零": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9};
  function kanjiToInt(k) {
    var total = 0, sect = 0, cur = 0, seen = false;
    for (var i = 0; i < k.length; i++) {
      var c = k[i];
      if (c in KNUM) { cur = cur * 10 + KNUM[c]; seen = true; }
      else if (c === "十" || c === "百" || c === "千") { sect += (cur || 1) * (c === "十" ? 10 : c === "百" ? 100 : 1000); cur = 0; seen = true; }
      else if (c === "万") { total += (sect + cur || 1) * 10000; sect = 0; cur = 0; seen = true; }
      else return null;
    }
    return seen ? total + sect + cur : null;
  }
  var SPOKEN_UNITS = [["平米", "㎡"], ["平方メートル", "㎡"], ["立米", "㎥"], ["立方メートル", "㎥"], ["メーター", "m"], ["メートル", "m"], ["にんく", "人工"], ["ニンク", "人工"]];
  // 区切り: 「。」・改行・「改行」「次の行」「それから」「それと」、「次」「つぎ」は「次回」「次第」などの言葉の頭では区切らない
  var SEP_RE = /[。\n]|(?:改行|次の行|それから|それと)(?:は|に)?[、\s]*|(?:次|つぎ)(?![回第期週月年号の日])(?:は|に)?[、\s]*/;
  var SPOKEN_TAG_RE = /^(材料費?|労務費?|法定福利費?|安全衛生経費|安全衛生|安全|建退共掛金|建退共)(?:で|は)?[、,\s]+/;
  function speechLine(seg) {
    var t = seg.replace(/[、,]\s*/g, " ").replace(/\s+/g, " ").trim().replace(/(です|でした|になります)$/, "").trim();
    if (!t) return "";
    var reduced = /(※|軽減(税率)?)$/.test(t);
    if (reduced) t = t.replace(/\s*(※|軽減(税率)?)$/, "");
    var tag = "", m = SPOKEN_TAG_RE.exec(t);
    if (m) { tag = "[" + m[1] + "] "; t = t.slice(m[0].length); }
    SPOKEN_UNITS.forEach(function (u) { t = t.split(u[0]).join(u[1]); });
    // 漢数字は、単位か「円」の直前・「単価」の直後だけ数字に直す(一宮・三菱などの名前は触らない)
    var unitAlt = UNIT_RE + "|円";
    t = t.replace(new RegExp("(?<![\\d〇零一二三四五六七八九十百千万])([〇零一二三四五六七八九十百千万]+)(?=\\s*(?:" + unitAlt + "))", "g"), function (a, k) { var v = kanjiToInt(k); return v == null ? a : String(v); });
    t = t.replace(/(単価|@)\s*([〇零一二三四五六七八九十百千万]+)/g, function (a, w, k) { var v = kanjiToInt(k); return v == null ? a : w + v; });
    t = t.replace(/(\d+)\s*点\s*(\d{1,2})(?!\d)/g, "$1.$2");             // 12点5 → 12.5
    t = t.replace(/\s*(?:かける|掛ける|カケル)\s*(?=\d)/g, " × ");
    t = t.replace(/\s*単価\s*/g, " @");
    t = t.replace(/@\s*([\d,]+万?)\s*円/g, "@$1");
    // 品名と数量の間に空白を入れる(「クロス張り替え12.5㎡ @1200」→「クロス張り替え 12.5㎡ @1200」)
    var re = new RegExp("^(.*?\\D)\\s*(\\d[\\d,]*(?:\\.\\d{1,2})?\\s*(?:" + UNIT_RE + ")\\s*(?:(?:[@×xX*])\\s*[\\d,]+万?\\s*円?|\\s+[\\d,]+万?\\s*円|[\\d,]+万?\\s*円))$");
    var q = re.exec(t);
    if (q) {
      var rest = q[2].replace(new RegExp("^(\\d[\\d,]*(?:\\.\\d{1,2})?\\s*(?:" + UNIT_RE + "))\\s*(?=[\\d])"), "$1 ");
      t = q[1].trim() + " " + rest;
    }
    return tag + t.replace(/\s+/g, " ").trim() + (reduced ? " ※" : "");
  }
  function fromSpeech(text) {
    var s = nfkc(text);
    if (s.length > 20000) throw err("話した文が長すぎます(2万文字まで)。分けて入れてください。");
    // 区切りの言葉で行に分ける。区切りの言葉そのものは残さない
    var out = [], rest = s;
    while (rest.length) {
      var m = SEP_RE.exec(rest);
      if (!m) { out.push(rest); break; }
      out.push(rest.slice(0, m.index));
      rest = rest.slice(m.index + m[0].length);
    }
    return out.map(speechLine).filter(Boolean).join("\n");
  }

  // メモ1つから3つの書類をまとめて作る(画面とテストの入口)
  function fromMemo(input, issuer, opts) {
    var r = makeReport(input), e = makeEstimate(r, opts), i = makeInvoice(e, issuer, opts);
    return {report: r, estimate: e, invoice: i, receipt: makeReceipt(i, {date: (opts || {}).receipt_date, proviso: (opts || {}).proviso})};
  }

  // ---- 0.6.0 自社の設定(屋号・住所・電話・登録番号・振込先・ロゴ・印影・下の一言・色・品目の表の列の順) ----
  // 端末の中(ブラウザの保存領域)と、JSON のファイルに書き出して別の端末へ移す。どこにも送らない
  var COLUMNS = ["品名", "数量", "単価", "金額", "税率"];      // 品目の表に出せる列
  var COLUMNS_REQUIRED = ["品名", "金額", "税率"];             // 外せない列(請求書の取引の内容・税率)
  var DEFAULT_ACCENT = "#1f5fa8";
  var MAX_IMAGE = 1500000;                                       // 画像1つ(data URL)約1.5MB まで
  var SETTINGS_LIMITS = {name: 100, regno: 20, address: 200, phone: 40, bank: 300, footer: 500};
  function defaultSettings() {
    return {name: "", regno: "", reg_end: "", address: "", phone: "", bank: "", footer: "", pay_terms: "", doc_no: "", logo: "", seal: "", accent: DEFAULT_ACCENT, columns: COLUMNS.slice()};
  }
  function cleanImage(v) {
    v = String(v == null ? "" : v);
    return v.length <= MAX_IMAGE && /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v) ? v : "";
  }
  function normalizeSettings(raw) {
    raw = raw && typeof raw === "object" ? raw : {};
    var s = defaultSettings();
    Object.keys(SETTINGS_LIMITS).forEach(function (k) {
      if (raw[k] != null) s[k] = String(raw[k]).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, SETTINGS_LIMITS[k]);
    });
    s.logo = cleanImage(raw.logo); s.seal = cleanImage(raw.seal);
    if (parseTerms(raw.pay_terms)) s.pay_terms = String(raw.pay_terms).trim();   // 0.11.0 読めない決まりは「なし」
    if (isDocNoMode(raw.doc_no)) s.doc_no = String(raw.doc_no);
    if (raw.reg_end != null && isRealDate(nfkc(raw.reg_end).trim())) s.reg_end = nfkc(raw.reg_end).trim();   // 0.25.0 暦に無い日は「なし」       // 0.13.0 読めない付け方は「付けない」
    if (/^#[0-9a-fA-F]{6}$/.test(String(raw.accent || ""))) s.accent = String(raw.accent).toLowerCase();
    if (Array.isArray(raw.columns)) {
      var cols = [];
      raw.columns.forEach(function (c) { c = String(c); if (COLUMNS.indexOf(c) >= 0 && cols.indexOf(c) < 0) cols.push(c); });
      COLUMNS_REQUIRED.forEach(function (c) { if (cols.indexOf(c) < 0) cols.push(c); });   // 外せない列は必ず残す
      s.columns = cols;
    }
    return s;
  }
  // 先に出た軽い版(0.6.0 初版・保存名 genba-shorui:company:v1)の設定を引き継ぐ。名前と登録番号は持たないので空のまま
  var OLD_COLORS = {blue: "#1f5fa8", green: "#2e7d4f", brown: "#8a4b2a", black: "#1d2430"};
  function migrateCompany(old) {
    old = old && typeof old === "object" ? old : {};
    return normalizeSettings({address: old.address, phone: old.phone, bank: old.bank, footer: old.note,
      logo: old.logo, seal: old.seal, accent: OLD_COLORS[old.color] || DEFAULT_ACCENT});
  }
  // 書き出し: {app, type, format, version, exported_at, settings, paper}
  function exportSettings(settings, paper, now) {
    return JSON.stringify({app: "genba-shorui", type: "settings", format: 1, version: VERSION, exported_at: (now || new Date()).toISOString(),
      settings: normalizeSettings(settings), paper: paper ? normalizePaper(paper) : null}, null, 2);
  }
  function importSettings(text) {
    var o;
    if (String(text || "").length > 8000000) throw err("設定のファイルが大きすぎます。");
    try { o = typeof text === "string" ? JSON.parse(text) : text; } catch (e) { throw err("設定のファイル(JSON)として読めませんでした。このアプリの「設定を書き出す」で作ったファイルを選んでください。"); }
    if (!o || o.app !== "genba-shorui" || o.type !== "settings") throw err("このアプリの設定のファイルではありません(「設定を書き出す」で作ったファイルを選んでください)。");
    if (o.format !== 1) throw err("新しい版で作った設定のファイルです。アプリを新しくしてから読み込んでください。");
    var notes = [];
    var raw = o.settings || {};
    ["logo", "seal"].forEach(function (k) { if (raw[k] && !cleanImage(raw[k])) notes.push((k === "logo" ? "ロゴ" : "印影") + "の画像は読めない形か大きすぎるため、読み込みませんでした。"); });
    return {settings: normalizeSettings(raw), paper: o.paper ? normalizePaper(o.paper) : null, notes: notes};
  }

  // ---- 0.6.0 書類の中身を差し込み用の値にする(Excel のひな形と紙の用紙で同じものを使う) ----
  var KIND_TITLE = {report: "作業日報", estimate: "御見積書", invoice: "請求書", receipt: "領収書"};
  function honorific(n) { n = String(n || "").trim(); return !n ? "" : (/(様|御中|殿)$/.test(n) ? n : n + " 様"); }
  function dateJa(d) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ""); return m ? m[1] + "年" + (+m[2]) + "月" + (+m[3]) + "日" : String(d || ""); }
  function docData(out, settings, kind) {
    var s = normalizeSettings(settings), r = out.report, e = out.estimate, iv = out.invoice, inv = iv.invoice, by = {}, rc = out.receipt || null;
    kind = KIND_TITLE[kind] ? kind : "invoice";
    e.totals.forEach(function (t) { by[t.rate] = t; });
    var reduced = e.items.some(function (it) { return it.reduced; });
    var fields = {
      "書類名": KIND_TITLE[kind], "現場名": r.site, "日付": dateJa(kind === "report" ? r.date : kind === "receipt" && rc ? rc.date : inv.date), "天気": r.weather,
      "お客様": honorific(inv.buyer.name), "自分の名前": inv.issuer.name, "登録番号": inv.issuer.registration_number,
      "住所": s.address, "電話": s.phone, "振込先": kind === "invoice" ? s.bank : "", "備考": s.footer,
      "合計": e.totals.reduce(function (a, t) { return a + t.amount; }, 0),
      "10%対象": by[10] ? by[10].amount : 0, "消費税10%": by[10] ? by[10].tax : 0,
      "8%対象": by[8] ? by[8].amount : 0, "消費税8%": by[8] ? by[8].tax : 0,
      "請求金額": kind === "invoice" ? (iv.balance_due == null ? iv.grand_total : iv.balance_due) : iv.grand_total,
      "税込合計": iv.grand_total, "既入金": kind === "invoice" && iv.paid_total ? iv.paid_total : "", "軽減の注記": reduced ? "※は軽減税率(8%)の対象です。" : "",
      "作業した人": r.workers.map(function (w) { return w.name + " " + qtyText(w.hours100) + "時間"; }).join("、"),
      "作業の記録": r.notes.join("、"), "有効期限": kind === "estimate" ? "発行から" + e.valid_days + "日" : "",
      "支払期限": kind === "invoice" && iv.due_date ? dateJa(iv.due_date) : "", "支払条件": kind === "invoice" ? (iv.pay_terms_label || "") : "",
      "領収金額": kind === "receipt" && rc ? rc.amount : "", "但し書き": kind === "receipt" && rc ? "但し " + rc.proviso : "",
      "印紙税": kind === "receipt" && rc && rc.stamp.needed && rc.stamp.known ? rc.stamp.amount : "",
      "書類番号": DOCNO_KINDS.indexOf(kind) >= 0 && out.doc_nos && out.doc_nos[kind] ? String(out.doc_nos[kind]) : ""
    };
    // 0.12.0: 全額を受け取っていない領収書には税率ごとの欄を入れない(分けられないため)
    if (kind === "receipt" && rc && !rc.by_rate.length) ["10%対象", "消費税10%", "8%対象", "消費税8%"].forEach(function (k) { fields[k] = ""; });
    // 0.7.0: 見積内訳書の5項目(Excel のひな形の {{労務費}} など・紙の用紙)。書いていない項目は空、0円・計上不可を選んだ時はその書き方
    FIVE_ITEMS.forEach(function (k) {
      var b = (e.breakdown || []).filter(function (x) { return x.category === k; })[0];
      fields[k] = !b ? "" : (b.filled ? (b.filled === "zero" ? 0 : b.text) : b.amount);
    });
    var items = e.items.map(function (it, i) {
      return {"No": i + 1, "品名": it.description + (it.reduced ? " ※" : ""), "数量": it.qty100 / 100, "単位": it.unit, "単価": it.unit_price,
        "金額": it.amount, "税率": it.rate + "%" + (it.reduced ? "(軽減)" : ""), "区分": it.category || "その他"};
    });
    return {kind: kind, fields: fields, items: items, rates: e.totals.map(function (t) { return t.rate; })};
  }

  // ---- 0.13.0 書類番号(見積書・請求書・領収書)。自社の設定で「付ける」を選んだ時だけ ----
  // 番号は書類の日付の年月(または年)ごとに 001 から数える。1つの現場の下書きで一度付いた番号は、作り直しても変わらない
  // (誤字を直して何度「書類を作る」を押しても番号が飛ばない)。「入力を消す」(次の現場)で次の番号へ進む。
  // 使った番号は端末の中にだけ残す(送らない)。番号を飛ばした・重ねたかの判断はしない(使う人の台帳と合わせる)
  var DOCNO_MODES = {"": "付けない", ym: "年月ごと(2026-12-001)", y: "年ごと(2026-0001)"};
  function isDocNoMode(m) { return m === "ym" || m === "y"; }
  var DOCNO_KINDS = ["estimate", "invoice", "receipt"];
  var MAX_SEQ = 99999;
  function docNoPeriod(mode, date) {
    var m = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(date || ""));
    if (!m || !isDocNoMode(mode)) return "";
    return mode === "ym" ? m[1] + "-" + m[2] : m[1];
  }
  function formatDocNo(mode, date, seq) {
    var per = docNoPeriod(mode, date);
    seq = Math.floor(Number(seq));
    if (!per || !(seq >= 1 && seq <= MAX_SEQ)) return "";
    return per + "-" + String(seq).padStart(mode === "ym" ? 3 : 4, "0");
  }
  function normalizeDocNoState(raw) {
    if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch (e) { raw = null; } }
    raw = raw && typeof raw === "object" ? raw : {};
    var st = {format: 1, mode: isDocNoMode(raw.mode) ? String(raw.mode) : "", counters: {}, current: {}};
    var c = raw.counters && typeof raw.counters === "object" ? raw.counters : {};
    Object.keys(c).slice(0, 2000).forEach(function (k) {
      var v = Math.floor(Number(c[k]));
      if (/^(estimate|invoice|receipt):\d{4}(-\d{2})?$/.test(k) && v >= 0 && v <= MAX_SEQ) st.counters[k] = v;
    });
    var cur = raw.current && typeof raw.current === "object" ? raw.current : {};
    DOCNO_KINDS.forEach(function (k) { var v = nfkc(cur[k]).trim().slice(0, 40); if (v && !/[\u0000-\u001F<>]/.test(v)) st.current[k] = v; });
    return st;
  }
  // 下書きの書類に番号を付ける(付いていれば変えない)。dates = {estimate: "2026-12-10", invoice: ..., receipt: ...}
  // 0.21.0 ledger を渡すと、いまの下書きの番号に台帳で書き損じの印が付いている時は、その番号を使わず新しい番号で作り直す(下書きは打ち直さない)
  function assignDocNos(state, mode, dates, ledger) {
    var st = normalizeDocNoState(state), notes = [], renumbered = [];
    mode = isDocNoMode(mode) ? String(mode) : "";
    if (st.mode !== mode) { st.mode = mode; st.current = {}; }        // 付け方を変えたら、いまの下書きの番号は付け直す
    if (!mode) return {state: st, numbers: {}, notes: notes, renumbered: renumbered};
    if (ledger != null) {
      var voided = {};
      normalizeLedger(ledger).rows.forEach(function (r) { if (r.voided) voided[r.kind + " " + r.no] = r.voided; });
      DOCNO_KINDS.forEach(function (k) {
        var cur = st.current[k];
        if (cur && voided[k + " " + cur] && dates && dates[k]) { renumbered.push({kind: k, old: cur, voided: voided[k + " " + cur]}); delete st.current[k]; }
      });
    }
    DOCNO_KINDS.forEach(function (k) {
      if (st.current[k] || !dates || !dates[k]) return;
      var per = docNoPeriod(mode, dates[k]);
      if (!per) return;
      var key = k + ":" + per, next = (st.counters[key] || 0) + 1;
      if (next > MAX_SEQ) { notes.push(KIND_TITLE[k] + "の番号が " + per + " の上限(" + MAX_SEQ + ")に達したため、付けていません。"); return; }
      st.counters[key] = next;
      st.current[k] = formatDocNo(mode, dates[k], next);
    });
    renumbered.forEach(function (o) {
      o.no = st.current[o.kind] || "";
      notes.push(KIND_TITLE[o.kind] + "の番号 " + o.old + " は書き損じの印(" + o.voided + ")が付いているので、" + (o.no ? "新しい番号 " + o.no + " で作り直しました" : "番号を付けずに作りました") + "(" + o.old + " の行は書き損じのまま台帳に残ります)。");
    });
    var numbers = {};
    DOCNO_KINDS.forEach(function (k) { if (st.current[k]) numbers[k] = st.current[k]; });
    return {state: st, numbers: numbers, notes: notes, renumbered: renumbered};
  }
  // 次の現場へ(「入力を消す」): いまの下書きの番号を外す。使った番号の数(counters)は残す
  function resetDocNos(state) { var st = normalizeDocNoState(state); st.current = {}; return st; }
  // ほかのアプリの続きから始める: その年月(年)の次の番号を n にする(n-1 まで使ったことにする)。下げると番号が重なるので知らせる
  function setNextDocNo(state, mode, kind, date, n) {
    var st = normalizeDocNoState(state), per = docNoPeriod(mode, date);
    n = Math.floor(Number(nfkc(n)));
    if (DOCNO_KINDS.indexOf(kind) < 0) throw err("書類の種類は 見積書・請求書・領収書 のどれかです。");
    if (!per) throw err("番号の付け方(年月ごと・年ごと)を先に選んでください。");
    if (!(n >= 1 && n <= MAX_SEQ)) throw err("次の番号は 1〜" + MAX_SEQ + " の数字で入れてください。");
    var key = kind + ":" + per, before = st.counters[key] || 0, notes = [];
    st.counters[key] = n - 1;
    if (n - 1 < before) notes.push(KIND_TITLE[kind] + "の " + per + " は " + before + " 番まで使っています。次を " + n + " 番にすると、前に出した書類と番号が重なることがあります。");
    return {state: st, next: formatDocNo(mode, date, n), notes: notes};
  }

  // ---- 0.14.0 書類の台帳(番号を付けた見積書・請求書・領収書の一覧)。端末の中だけに残し、CSV で書き出す ----
  // 同じ番号の書類を作り直したら上書き(行が増えない)。入金の照らし合わせ・控えに使う。入金済みかの判断はしない(使う人の通帳と合わせる)
  var LEDGER_MAX = 3000, LEDGER_KIND = {estimate: "見積書", invoice: "請求書", receipt: "領収書"};
  var LEDGER_COLS = ["書類", "書類番号", "日付", "お客様", "現場名", "合計(税込)", "既入金", "請求・領収の金額", "支払期限", "入金日", "最後に作った日時", "もとの請求書番号", "領収書番号"];
  var LEDGER_VOID_COL = "書き損じ", LEDGER_REDO_COLS = ["作り直す前の番号", "作り直した番号"];
  var DOCNO_RE = /^\d{4}(-\d{2})?-\d{3,5}$/, DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  function ledText(v, max) { v = nfkc(v).replace(/[\u0000-\u001F\u007F]/g, " ").trim(); return v.slice(0, max || 80); }
  function ledInt(v) { v = Number(v); return isFinite(v) && Math.floor(v) === v && Math.abs(v) <= 1e12 ? v : null; }
  function normalizeLedgerRow(r) {
    if (!r || typeof r !== "object" || DOCNO_KINDS.indexOf(r.kind) < 0 || !DOCNO_RE.test(String(r.no || ""))) return null;
    var o = {kind: String(r.kind), no: String(r.no), date: DATE_RE.test(String(r.date || "")) ? String(r.date) : "", buyer: ledText(r.buyer), site: ledText(r.site),
      total: ledInt(r.total), paid: ledInt(r.paid), amount: ledInt(r.amount), due: DATE_RE.test(String(r.due || "")) ? String(r.due) : "", made: ledText(r.made, 25)};
    if (o.total == null || o.amount == null) return null;
    if (o.paid == null) o.paid = 0;
    // 0.15.0 入金日(請求書だけ・使う人が付けた日。NEXUS は入金を判断しない)
    if (o.kind === "invoice" && isRealDate(r.paid_on)) o.paid_on = String(r.paid_on);
    // 0.17.0 請求書の税率ごとの合計(全額の請求の時だけ。足して合計と合う時だけ残す)・領収書のもとの請求書の番号
    if (o.kind === "invoice" && Array.isArray(r.rates) && r.rates.length && r.rates.length <= 4 && !o.paid) {
      var rs = r.rates.map(function (t) { return t && (t.rate === 10 || t.rate === 8) ? {rate: t.rate, amount: ledInt(t.amount), tax: ledInt(t.tax)} : null; });
      if (rs.every(function (t) { return t && t.amount != null && t.tax != null && t.amount >= 0 && t.tax >= 0; }) && rs.reduce(function (a, t) { return a + t.amount + t.tax; }, 0) === o.total) o.rates = rs;
    }
    if (o.kind === "receipt" && DOCNO_RE.test(String(r.for_no || ""))) o.for_no = String(r.for_no);
    // 0.20.0 書き損じの印(使う人が付けた日)。行は消さず番号も使ったまま(欠番の説明に使える)。合計・未入金・領収書まだ には数えない
    if (isRealDate(r.voided)) o.voided = String(r.voided);
    // 0.23.0 作り直す前の番号(書き損じの番号を使わずに新しい番号で作り直した書類だけ・同じ種類の別の番号)
    if (DOCNO_RE.test(String(r.redo_of || "")) && String(r.redo_of) !== o.no) o.redo_of = String(r.redo_of);
    return o;
  }
  function normalizeLedger(raw) {
    if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch (e) { raw = null; } }
    var rows = raw && typeof raw === "object" && Array.isArray(raw.rows) ? raw.rows : [], seen = {}, out = [];
    rows.slice(-LEDGER_MAX).forEach(function (r) {
      var o = normalizeLedgerRow(r);
      if (!o || seen[o.kind + " " + o.no]) return;
      seen[o.kind + " " + o.no] = true; out.push(o);
    });
    return {format: 1, rows: out};
  }
  // 作った書類(fromMemo の結果と付いた番号)から台帳の行を作る。番号の無い書類は載せない
  // 0.23.0 redoOf = {invoice: "2026-12-001", ...}(assignDocNos の renumbered から)。作り直した書類の行に、作り直す前の番号を残す
  function ledgerRowsFrom(out, numbers, redoOf) {
    numbers = numbers || (out && out.doc_nos) || {};
    redoOf = redoOf || (out && out.doc_redo) || {};
    if (!out || !out.invoice) return [];
    var iv = out.invoice, inv = iv.invoice, e = out.estimate || {}, rc = out.receipt, rows = [];
    var due = iv.balance_due == null ? iv.grand_total : iv.balance_due;
    if (numbers.estimate) rows.push({kind: "estimate", no: numbers.estimate, date: e.date || inv.date, buyer: e.buyer || inv.buyer.name, site: e.site || iv.site, total: iv.grand_total, paid: 0, amount: iv.grand_total, due: ""});
    if (numbers.invoice) rows.push({kind: "invoice", no: numbers.invoice, date: inv.date, buyer: inv.buyer.name, site: iv.site, total: iv.grand_total, paid: iv.paid_total || 0, amount: due, due: iv.due_date || "", rates: inv.totals});
    if (numbers.receipt && rc) rows.push({kind: "receipt", no: numbers.receipt, date: rc.date, buyer: rc.buyer, site: rc.site, total: iv.grand_total, paid: iv.paid_total || 0, amount: rc.amount, due: "", for_no: numbers.invoice || ""});
    rows.forEach(function (r) { if (redoOf[r.kind]) r.redo_of = redoOf[r.kind]; });
    return rows.map(normalizeLedgerRow).filter(Boolean);
  }
  // 0.23.0 assignDocNos の renumbered → {種類: 作り直す前の番号}(新しい番号が付いた物だけ)
  function redoMap(renumbered) {
    var m = {};
    (renumbered || []).forEach(function (o) { if (o && o.no && o.old && o.no !== o.old) m[o.kind] = o.old; });
    return m;
  }
  // 0.23.0 「種類 作り直す前の番号」→ 作り直した番号(番号の順・書き損じにした作り直しは数えない)
  function redoneAsMap(lg) {
    var m = {};
    lg.rows.forEach(function (r) { if (r.redo_of && !r.voided) { var k = r.kind + " " + r.redo_of; (m[k] = m[k] || []).push(r.no); } });
    Object.keys(m).forEach(function (k) { m[k].sort(); });
    return m;
  }
  // 台帳に足す(同じ書類・同じ番号は上書き)。多すぎる時は古い行から外し、知らせる
  function ledgerAdd(ledger, rows, made) {
    var lg = normalizeLedger(ledger), notes = [];
    (rows || []).forEach(function (r) {
      var o = normalizeLedgerRow(Object.assign({}, r, {made: made || r.made || ""}));
      if (!o) return;
      var i = lg.rows.findIndex(function (x) { return x.kind === o.kind && x.no === o.no; });
      if (i >= 0) {
        // 0.15.0 作り直しても、使う人が付けた入金日は残す(金額が変わった時は知らせる)
        var old = lg.rows[i];
        if (old.voided && !o.voided) {
          o.voided = old.voided;
          notes.push(LEDGER_KIND[o.kind] + " " + o.no + " は書き損じの印(" + old.voided + ")が付いた番号です。印は残しました(使い直す時は台帳で印を外してください)。");
        }
        if (old.redo_of && !o.redo_of) o.redo_of = old.redo_of;   // 0.23.0 同じ番号で作り直しても、作り直す前の番号の対は残す
        if (old.paid_on && !o.paid_on) {
          o.paid_on = old.paid_on;
          if (old.amount !== o.amount) notes.push("請求書 " + o.no + " は入金日 " + old.paid_on + " が付いたまま、請求の金額が " + old.amount + "円から " + o.amount + "円に変わりました。通帳と合わせてください。");
        }
        lg.rows[i] = o;
      } else lg.rows.push(o);
    });
    if (lg.rows.length > LEDGER_MAX) {
      var drop = lg.rows.length - LEDGER_MAX;
      lg.rows = lg.rows.slice(drop);
      notes.push("台帳は " + LEDGER_MAX + " 件までです。古い " + drop + " 件を外しました(先に CSV で書き出しておくと残せます)。");
    }
    return {ledger: lg, notes: notes};
  }
  // CSV のひと升。=・+・-・@ で始まる文字は Excel が式として読むので頭に ' を付ける(数の升は数のまま)
  function csvCell(v, isNum) {
    if (isNum) return v == null ? "" : String(v);
    v = String(v == null ? "" : v);
    if (/^[=+\-@\t\r]/.test(v)) v = "'" + v;
    return /[",\r\n]/.test(v) ? "\"" + v.replace(/"/g, "\"\"") + "\"" : v;
  }
  // Excel でそのまま開ける CSV(UTF-8 の BOM・CRLF)。日付・種類・番号の順に並べる。from/to(YYYY-MM-DD)で期間を絞れる
  function ledgerCsv(ledger, opts) {
    opts = opts || {};
    var lg = normalizeLedger(ledger), order = {estimate: 0, invoice: 1, receipt: 2};
    var rows = lg.rows.filter(function (r) {
      if (opts.from && DATE_RE.test(opts.from) && (!r.date || r.date < opts.from)) return false;
      if (opts.to && DATE_RE.test(opts.to) && (!r.date || r.date > opts.to)) return false;
      return true;
    }).sort(function (a, b) { return (a.date || "9999") < (b.date || "9999") ? -1 : (a.date || "9999") > (b.date || "9999") ? 1 : order[a.kind] - order[b.kind] || (a.no < b.no ? -1 : a.no > b.no ? 1 : 0); });
    // 0.20.0 書き損じの行がある時だけ、右端に「書き損じ」の列(印を付けた日)。無ければ前の版と同じ CSV
    var hasVoid = rows.some(function (r) { return r.voided; });
    // 0.23.0 書き損じの番号と作り直した番号の対(台帳の全体から引く)。対のある行がある時だけ右端に2列。無ければ前の版と同じ CSV
    var redone = redoneAsMap(lg), hasRedo = rows.some(function (r) { return r.redo_of || redone[r.kind + " " + r.no]; });
    var lines = [LEDGER_COLS.concat(hasVoid ? [LEDGER_VOID_COL] : [], hasRedo ? LEDGER_REDO_COLS : []).map(function (c) { return csvCell(c); }).join(",")];
    // 0.18.0 対になる番号: 領収書の行に もとの請求書番号、請求書の行に その請求書から作った領収書番号(台帳の全体から引く・期間で絞っても欠けない)
    var rcOf = receiptsByInvoice(lg);
    rows.forEach(function (r) {
      lines.push([csvCell(LEDGER_KIND[r.kind]), csvCell(r.no), csvCell(r.date), csvCell(r.buyer), csvCell(r.site), csvCell(r.total, true), csvCell(r.kind === "estimate" ? "" : r.paid, true), csvCell(r.amount, true), csvCell(r.due), csvCell(r.paid_on || ""), csvCell(r.made),
        csvCell(r.kind === "receipt" ? r.for_no || "" : ""), csvCell(r.kind === "invoice" ? (rcOf[r.no] || []).join(" ") : "")].concat(hasVoid ? [csvCell(r.voided || "")] : [], hasRedo ? [csvCell(r.redo_of || ""), csvCell((redone[r.kind + " " + r.no] || []).join(" "))] : []).join(","));
    });
    return {csv: "﻿" + lines.join("\r\n") + "\r\n", count: rows.length};
  }
  // 0.18.0 請求書の番号 → その請求書から作った領収書の番号(番号の順)
  function receiptsByInvoice(lg) {
    var m = {};
    lg.rows.forEach(function (r) { if (r.kind === "receipt" && r.for_no && !r.voided) (m[r.for_no] = m[r.for_no] || []).push(r.no); });   // 書き損じの領収書は「作った」に数えない
    Object.keys(m).forEach(function (k) { m[k].sort(); });
    return m;
  }
  // 台帳のまとめ(画面に出す): 種類ごとの件数と、請求書の金額の合計・入金日の無い請求書・入金日はあるが領収書をまだ作っていない請求書
  function ledgerSummary(ledger) {
    var lg = normalizeLedger(ledger), s = {count: lg.rows.length, estimate: 0, invoice: 0, receipt: 0, invoiced: 0, received: 0, unpaid: 0, unpaid_total: 0, no_receipt: 0, no_receipt_total: 0, voided: 0, redone: 0};
    var rcOf = receiptsByInvoice(lg);
    lg.rows.forEach(function (r) {
      if (r.redo_of && !r.voided) s.redone++;   // 0.23.0 書き損じの番号から作り直した書類の数
      if (r.voided) { s.voided++; return; }   // 0.20.0 書き損じは件数を別に数え、金額には入れない
      s[r.kind]++;
      if (r.kind === "invoice") {
        s.invoiced += r.amount;
        if (!r.paid_on && r.amount > 0) { s.unpaid++; s.unpaid_total += r.amount; }
        if (r.paid_on && r.amount > 0 && !rcOf[r.no]) { s.no_receipt++; s.no_receipt_total += r.amount; }
      }
      if (r.kind === "receipt") s.received += r.amount;
    });
    return s;
  }
  // 0.18.0 入金日を付けたが、まだ領収書を作っていない請求書(入金日の古い順)。各請求書の行には、作った領収書の番号(receipts)も付ける
  // 領収書を渡すかは判断しない(振込で領収書の要らないお客様もある)。台帳に残った領収書(番号を付けた物)だけで数える
  function ledgerReceiptStatus(ledger) {
    var lg = normalizeLedger(ledger), rcOf = receiptsByInvoice(lg), res = {pending: [], pending_total: 0, done: [], by_invoice: {}};
    lg.rows.forEach(function (r) {
      if (r.kind !== "invoice" || r.voided) return;
      var rcs = rcOf[r.no] || [];
      res.by_invoice[r.no] = rcs.slice();
      if (!r.paid_on || r.amount <= 0) return;
      var o = {no: r.no, date: r.date, buyer: r.buyer, site: r.site, amount: r.amount, paid_on: r.paid_on, receipts: rcs.slice()};
      if (rcs.length) res.done.push(o); else { res.pending.push(o); res.pending_total += r.amount; }
    });
    var byPaid = function (a, b) { return a.paid_on < b.paid_on ? -1 : a.paid_on > b.paid_on ? 1 : a.no < b.no ? -1 : a.no > b.no ? 1 : 0; };
    res.pending.sort(byPaid); res.done.sort(byPaid);
    return res;
  }

  // ---- 0.20.0 書き損じの印(金額・お客様を間違えた書類)。行は消さない ----
  // 適格請求書の写しは保存が要るので、台帳の行は消さずに印だけ付ける。番号は使ったまま(次の番号は戻さない)。
  // 印の付いた行は 合計・入金日の無い請求書・領収書まだ・入金のお願い・領収書を作る から外す。CSV には「書き損じ」の列で残る
  function ledgerSetVoid(ledger, kind, no, on, today) {
    var lg = normalizeLedger(ledger), notes = [];
    kind = String(kind || ""); no = nfkc(no == null ? "" : no).trim();
    var r = lg.rows.find(function (x) { return x.kind === kind && x.no === no; });
    if (!r) throw err("台帳に" + (LEDGER_KIND[kind] || "書類") + " " + (no || "(番号なし)") + " がありません。");
    var name = LEDGER_KIND[kind] + " " + no;
    if (!on) {
      if (!r.voided) notes.push(name + " には書き損じの印が付いていません。");
      // 0.23.0 作り直した後の番号がある時、印を外すと前の番号と作り直した番号の両方が金額に入る(二重の請求にならないか)
      var redo = r.voided ? redoneAsMap(lg)[kind + " " + no] || [] : [];
      if (redo.length) notes.push(name + " は " + redo.join("・") + " で作り直しています。印を外すと " + no + " と " + redo.join("・") + " の両方が金額に入ります(二重の" + (kind === "receipt" ? "領収書" : kind === "invoice" ? "請求" : "見積") + "にならないか確かめてください)。");
      delete r.voided;
      return {ledger: lg, notes: notes, row: r};
    }
    if (!isRealDate(today)) throw err("今日の日付が読めません。");
    if (r.voided) { notes.push(name + " には前から書き損じの印(" + r.voided + ")が付いています。"); return {ledger: lg, notes: notes, row: r}; }
    if (kind === "invoice" && r.paid_on) throw err(name + " には入金日 " + r.paid_on + " が付いています。入金のあった請求書は書き損じにしません(間違いなら、先に入金日を外してください)。");
    r.voided = today;
    if (kind === "invoice") {
      var rcs = receiptsByInvoice(lg)[no] || [];
      if (rcs.length) notes.push("この請求書から作った領収書 " + rcs.join("・") + " は書き損じにしていません(渡していなければ、領収書も書き損じにしてください)。");
    }
    if (kind === "receipt" && r.for_no) notes.push("もとの請求書 " + r.for_no + " は、領収書をまだ作っていない請求書に戻ります(入金日はそのまま)。");
    if (r.redo_of) notes.push(name + " は " + r.redo_of + " を作り直した書類です(" + r.redo_of + " も書き損じのままです)。");
    notes.push("番号 " + no + " は使ったままにします(次の番号は戻しません)。お客様に渡していた時は、書き損じと伝えて作り直してください。");
    return {ledger: lg, notes: notes, row: r};
  }

  // ---- 0.19.0 台帳の CSV を読み戻す(機種変更・ブラウザを変えた時の手動の引っ越し) ----
  // このページの「台帳を CSV で書き出す」で作った CSV(Excel で開いて保存し直した物も)を、いまの台帳に足す。端末にある行は消さない・上書きしない
  // 同じ書類・同じ番号が端末にあれば端末の行を残す(入金日が端末に無く CSV にある時だけ入金日を足す)。次の書類番号は読み戻した番号の続きにする
  var LEDGER_KIND_OF = {"見積書": "estimate", "請求書": "invoice", "領収書": "receipt"};
  var LEDGER_NEED = ["書類", "書類番号", "日付", "お客様", "現場名", "合計(税込)", "請求・領収の金額"];
  var CSV_MAX_BYTES = 5 * 1024 * 1024;
  function parseCsv(text) {
    var rows = [], row = [], cell = "", q = false, i = 0, c;
    text = String(text == null ? "" : text).replace(/^﻿/, "");
    for (; i < text.length; i++) {
      c = text[i];
      if (q) {
        if (c === "\"") { if (text[i + 1] === "\"") { cell += "\""; i++; } else q = false; } else cell += c;
      } else if (c === "\"" && cell === "") q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\r" || c === "\n") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += c;
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ""; }); });
  }
  // 書き出す時に式よけで付けた頭の ' を外す
  function csvBack(v) { v = nfkc(v == null ? "" : v).trim(); return /^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v; }
  // Excel が 2026/12/1 に変えた日付も読む。ありえない日付は空
  function csvDate(v) {
    var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:\s.*)?$/.exec(csvBack(v));
    if (!m) return "";
    var d = m[1] + "-" + ("0" + m[2]).slice(-2) + "-" + ("0" + m[3]).slice(-2);
    return isRealDate(d) ? d : "";
  }
  // Excel が 12,000 や ¥12,000 にした金額も読む。空は null・読めない時は NaN
  function csvInt(v) {
    v = csvBack(v).replace(/[,\s円¥\\]/g, "");
    if (v === "") return null;
    return /^-?\d+$/.test(v) ? Number(v) : NaN;
  }
  // 端末のファイルの中身(バイト)を文字にする。UTF-8 で読めなければ Shift_JIS(Excel の「CSV(コンマ区切り)」で保存し直した時)
  function ledgerCsvText(bytes) {
    var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (u8.length > CSV_MAX_BYTES) throw err("CSV が大きすぎます(5MB まで)。");
    var head = function (t) { var r = parseCsv(t.slice(0, 2000))[0] || []; return r.map(function (x) { return nfkc(x).trim(); }); };
    var ok = function (t) { var h = head(t); return LEDGER_NEED.every(function (k) { return h.indexOf(k) >= 0; }); };
    var t = "";
    try { t = new TextDecoder("utf-8", {fatal: true}).decode(u8); if (ok(t)) return t; } catch (e) { t = ""; }
    try { var s = new TextDecoder("shift_jis").decode(u8); if (ok(s)) return s; } catch (e) { /* この端末は Shift_JIS を読めない */ }
    return t || new TextDecoder("utf-8").decode(u8);
  }
  function ledgerImportCsv(ledger, text, opts) {
    opts = opts || {};
    var rows = parseCsv(text);
    if (!rows.length) throw err("CSV が空です。");
    var head = rows[0].map(function (x) { return nfkc(x).trim(); }), col = {};
    head.forEach(function (h, i) { if (!(h in col)) col[h] = i; });
    var miss = LEDGER_NEED.filter(function (k) { return !(k in col); });
    if (miss.length) throw err("CSV の1行目に「" + miss.join("」「") + "」の列がありません。このページの「台帳を CSV で書き出す」で作った CSV を選んでください(Excel で保存し直した時は「CSV UTF-8」か「CSV(コンマ区切り)」で)。");
    var get = function (r, k) { return k in col ? r[col[k]] : ""; };
    var lg = normalizeLedger(ledger), at = {}, seen = {}, res = {added: 0, kept: 0, filled: 0, skipped: [], notes: []}, addedInv = 0;
    lg.rows.forEach(function (r, i) { at[r.kind + " " + r.no] = i; });
    rows.slice(1).forEach(function (r, i) {
      var line = i + 2, kind = LEDGER_KIND_OF[csvBack(get(r, "書類"))], no = csvBack(get(r, "書類番号"));
      var skip = function (why) { res.skipped.push({line: line, no: no, reason: why}); };
      if (!kind) return skip("書類の種類(見積書・請求書・領収書)が読めません");
      if (!DOCNO_RE.test(no)) return skip("書類番号の形が違います");
      var total = csvInt(get(r, "合計(税込)")), amount = csvInt(get(r, "請求・領収の金額")), paid = csvInt(get(r, "既入金"));
      if (total == null || amount == null || isNaN(total) || isNaN(amount) || isNaN(paid)) return skip("金額が読めません");
      var key = kind + " " + no;
      if (seen[key]) return skip("同じ書類番号が CSV の中に2回あります(先の行を使いました)");
      seen[key] = true;
      var o = normalizeLedgerRow({kind: kind, no: no, date: csvDate(get(r, "日付")), buyer: csvBack(get(r, "お客様")), site: csvBack(get(r, "現場名")),
        total: total, paid: paid == null ? 0 : paid, amount: amount, due: csvDate(get(r, "支払期限")), made: csvBack(get(r, "最後に作った日時")),
        paid_on: csvDate(get(r, "入金日")), for_no: csvBack(get(r, "もとの請求書番号")), voided: csvDate(get(r, LEDGER_VOID_COL)), redo_of: csvBack(get(r, LEDGER_REDO_COLS[0]))});
      if (!o) return skip("行が読めません");
      if (key in at) {
        var old = lg.rows[at[key]];
        if (!old.redo_of && o.redo_of) old.redo_of = o.redo_of;   // 0.23.0 作り直す前の番号の対は、端末に無ければ足す(金額は変えない)
        if (old.kind === "invoice" && !old.paid_on && o.paid_on) { old.paid_on = o.paid_on; res.filled++; } else res.kept++;
        return;
      }
      if (lg.rows.length >= LEDGER_MAX) return skip("台帳は " + LEDGER_MAX + " 件までです");
      at[key] = lg.rows.length; lg.rows.push(o); res.added++; if (kind === "invoice") addedInv++;
    });
    res.ledger = lg;
    // 次の書類番号を、台帳にある番号の続きにする(新しい端末で 001 から付けて重ならないように)
    if (opts.doc_no_state !== undefined) {
      var st = normalizeDocNoState(opts.doc_no_state), up = {};
      lg.rows.forEach(function (r) {
        var m = /^(\d{4}(?:-\d{2})?)-(\d{3,5})$/.exec(r.no), k = r.kind + ":" + (m ? m[1] : ""), n = m ? Number(m[2]) : 0;
        if (m && n <= MAX_SEQ && (st.counters[k] || 0) < n) { st.counters[k] = n; up[k] = true; }
      });
      var raised = Object.keys(up).length;
      res.doc_no_state = st; res.raised = raised;
      if (raised) res.notes.push("次の書類番号を、台帳にある番号の続きにしました(重ならないように)。");
    }
    if (addedInv) res.notes.push("CSV には税率ごとの内訳が無いので、読み戻した請求書から作る領収書は税込の額で印紙の目安を出します。");
    return res;
  }

  // ---- 0.15.0 入金日を付ける・期限を過ぎた未入金を上に出す ----
  // 入金したかは NEXUS が判断しない。使う人が通帳を見て付けた日だけで「入金日の無い請求書」を数える
  function isRealDate(v) {
    v = String(v == null ? "" : v);
    if (!DATE_RE.test(v)) return false;
    var y = +v.slice(0, 4), m = +v.slice(5, 7), d = +v.slice(8, 10), t = new Date(Date.UTC(y, m - 1, d));
    return y >= 1900 && t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
  }
  function dayDiff(a, b) { return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000); }
  // 請求書の番号に入金日を付ける(空で外す)。今日より後の日は付けない。請求書の日付より前の日は付けて知らせる
  function ledgerSetPaid(ledger, no, date, today) {
    var lg = normalizeLedger(ledger), notes = [];
    no = nfkc(no).trim(); date = nfkc(date == null ? "" : date).trim();
    var r = lg.rows.find(function (x) { return x.kind === "invoice" && x.no === no; });
    if (!r) throw err("台帳に請求書 " + (no || "(番号なし)") + " がありません。");
    if (date && r.voided) throw err("請求書 " + no + " は書き損じの印が付いています。入金日を付ける時は、先に印を外してください。");
    // 0.22.0 この請求書から作った領収書(書き損じでない物)。入金日を外す・変える時に知らせる(領収書の行は動かさない)
    var rcs = lg.rows.filter(function (x) { return x.kind === "receipt" && x.for_no === no && !x.voided; })
      .map(function (x) { return {no: x.no, date: x.date, amount: x.amount}; }).sort(function (a, b) { return a.no < b.no ? -1 : a.no > b.no ? 1 : 0; });
    var rcText = function (list) { return list.map(function (x) { return x.no + (x.date ? "(受け取った日 " + x.date + ")" : ""); }).join("・"); };
    if (!date) {
      if (!r.paid_on) notes.push("請求書 " + no + " には入金日が付いていません。");
      else if (rcs.length) notes.push("請求書 " + no + " から作った領収書 " + rcText(rcs) + " は台帳に残っています。入金が無かったのなら、その領収書を書き損じにしてください(お客様に渡していた時は、書き損じと伝えて返してもらってください)。");
      delete r.paid_on;
      return {ledger: lg, notes: notes, row: r, receipts: rcs};
    }
    if (!isRealDate(date)) throw err("入金した日は 2026-12-25 の形の、ある日付で入れてください。");
    if (isRealDate(today) && date > today) throw err("入金した日が今日(" + today + ")より後になっています。");
    if (r.date && date < r.date) notes.push("入金した日 " + date + " が請求書の日付 " + r.date + " より前です(前払いならそのままで構いません)。");
    // 入金日を変えた時、前の入金日で作った領収書は受け取った日が前の日のまま(台帳から作り直すと同じ番号で新しい日になる)
    var stale = r.paid_on && r.paid_on !== date ? rcs.filter(function (x) { return x.date === r.paid_on; }) : [];
    if (stale.length) notes.push("領収書 " + rcText(stale) + " は前の入金日 " + r.paid_on + " で作っています。受け取った日を " + date + " に直すなら、台帳から領収書を作り直してください(同じ領収書番号のままです)。");
    r.paid_on = date;
    return {ledger: lg, notes: notes, row: r, receipts: rcs};
  }
  // 入金日の無い請求書を「期限を過ぎた(古い期限から)」「期限前」「期限の無い」に分ける。請求の金額が 0 の請求書(全額受け取り済み)は数えない
  function ledgerDues(ledger, today) {
    if (!isRealDate(today)) throw err("今日の日付が読めません。");
    var lg = normalizeLedger(ledger), res = {today: today, overdue: [], open: [], nodue: [], overdue_total: 0, open_total: 0, nodue_total: 0};
    lg.rows.forEach(function (r) {
      if (r.kind !== "invoice" || r.paid_on || r.amount <= 0 || r.voided) return;
      var o = {no: r.no, date: r.date, buyer: r.buyer, site: r.site, amount: r.amount, due: r.due, days: r.due ? dayDiff(r.due, today) : null};
      if (!r.due) { res.nodue.push(o); res.nodue_total += r.amount; }
      else if (r.due < today) { res.overdue.push(o); res.overdue_total += r.amount; }
      else { res.open.push(o); res.open_total += r.amount; }
    });
    var byDue = function (a, b) { return a.due < b.due ? -1 : a.due > b.due ? 1 : a.no < b.no ? -1 : a.no > b.no ? 1 : 0; };
    res.overdue.sort(byDue); res.open.sort(byDue);
    res.nodue.sort(function (a, b) { return (a.date || "9999") < (b.date || "9999") ? -1 : (a.date || "9999") > (b.date || "9999") ? 1 : a.no < b.no ? -1 : 1; });
    return res;
  }

  // ---- 0.16.0 入金のお願いの文(下書き)。台帳の入金日の無い請求書から、お客様に送る丁寧な文を作る ----
  // このアプリは送らない(使う人が写して、メール・LINE・手紙で送る)。遅延損害金・法的な言い方は入れない。入金したかは判断しない
  var REMIND_MAX = 20;
  function ledgerReminder(ledger, nos, today, me) {
    if (!isRealDate(today)) throw err("今日の日付が読めません。");
    me = me || {};
    var lg = normalizeLedger(ledger), list = (Array.isArray(nos) ? nos : [nos]).map(function (x) { return nfkc(x == null ? "" : x).trim(); }).filter(Boolean), seen = {}, rows = [];
    if (!list.length) throw err("入金のお願いの文を作る請求書を選んでください。");
    list.forEach(function (no) {
      if (seen[no]) return; seen[no] = true;
      var r = lg.rows.find(function (x) { return x.kind === "invoice" && x.no === no; });
      if (!r) throw err("台帳に請求書 " + no + " がありません。");
      if (r.voided) throw err("請求書 " + no + " は書き損じの印が付いています(入金のお願いは作りません)。");
      if (r.paid_on) throw err("請求書 " + no + " には入金日 " + r.paid_on + " が付いています(入金のお願いは作りません)。");
      if (r.amount <= 0) throw err("請求書 " + no + " は今回のご請求金額が0円です(全額を受け取り済み)。");
      rows.push(r);
    });
    if (rows.length > REMIND_MAX) throw err("1通にまとめる請求書は " + REMIND_MAX + " 件までです。");
    var buyer = rows[0].buyer;
    if (!buyer) throw err("請求書 " + rows[0].no + " にお客様の名前がありません。");
    rows.forEach(function (r) { if (r.buyer !== buyer) throw err("お客様が違う請求書(" + rows[0].no + " " + buyer + " と " + r.no + " " + (r.buyer || "名前なし") + ")は、別々の文にしてください。"); });
    rows.sort(function (a, b) { return (a.due || "9999") < (b.due || "9999") ? -1 : (a.due || "9999") > (b.due || "9999") ? 1 : a.no < b.no ? -1 : a.no > b.no ? 1 : 0; });
    var name = ledText(me.name, 60), bank = String(me.bank == null ? "" : me.bank).normalize("NFKC").replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, " ").trim().slice(0, 300), phone = ledText(me.phone, 40);
    var overdue = rows.filter(function (r) { return r.due && r.due < today; }), notes = [], total = 0, redo = [];
    rows.forEach(function (r) { total += r.amount; });
    var lead = overdue.length === rows.length ? "お支払期限を過ぎておりましたので" : overdue.length ? "お支払期限を過ぎたものがございましたので" : rows.every(function (r) { return r.due; }) ? "お支払期限が近づいてまいりましたので" : "ご請求から日が経っておりますので";
    var lines = [honorific(buyer), "", "いつもお世話になっております。" + (name ? name + "です。" : ""), "",
      "下記の請求書につきまして、" + lead + "、念のためご確認をお願いいたします。", ""];
    rows.forEach(function (r) {
      lines.push("・請求書番号 " + r.no + (r.date ? "(" + dateJa(r.date) + "付)" : "") + (r.site ? " " + r.site : ""));
      lines.push("  ご請求金額 " + r.amount.toLocaleString("ja-JP") + "円" + (r.due ? "/お支払期限 " + dateJa(r.due) : ""));
      // 0.24.0 書き損じの番号から作り直した請求書には、差し替えの一言を添える(前の番号に書き損じの印がある時だけ)
      var orig = r.redo_of ? lg.rows.find(function (x) { return x.kind === "invoice" && x.no === r.redo_of; }) : null;
      if (orig && orig.voided) {
        lines.push("  (先にお送りした請求書 " + orig.no + " は書き損じのため、この請求書に差し替えております。お手数ですが " + orig.no + " は破棄をお願いいたします)");
        redo.push({no: r.no, redo_of: orig.no});
      }
    });
    if (rows.length > 1) lines.push("  合計 " + total.toLocaleString("ja-JP") + "円");
    lines.push("");
    if (bank) lines.push("お振込先: " + bank, "");
    lines.push("行き違いでお支払いいただいておりましたら、ご容赦ください。");
    lines.push("ご不明な点がございましたら、お気軽にご連絡ください。" + (phone ? "(電話 " + phone + ")" : ""));
    lines.push("", "今後ともよろしくお願いいたします。");
    if (name) lines.push("", name);
    notes.push("送る前に、通帳で入金が無いことを確かめてください。このアプリは送りません(文を写して、メールなどで送ってください)。");
    redo.forEach(function (d) { notes.push("請求書 " + d.no + " は書き損じの " + d.redo_of + " を作り直した書類なので、差し替えの一言を入れました。" + d.redo_of + " をお客様に渡していなければ、その一言を消してください。"); });
    if (!overdue.length) notes.push("どの請求書もお支払期限を過ぎていません" + (rows.some(function (r) { return !r.due; }) ? "(期限の無い請求書を含みます)" : "") + "。");
    if (!name) notes.push("自分の名前(屋号)が空です。文の最後に名前を書き足してください。");
    if (!bank) notes.push("振込先が空です(自社の設定で入れると文に入ります)。");
    var subject = (rows.length === 1 ? "請求書 " + rows[0].no : "請求書 " + rows.length + " 件") + " のお支払いのご確認" + (name ? "(" + name + ")" : "");
    return {subject: subject, text: lines.join("\n") + "\n", buyer: buyer, nos: rows.map(function (r) { return r.no; }), total: total, overdue: overdue.length, redo: redo, notes: notes};
  }
  // 同じお客様の、期限を過ぎて入金日の無い請求書の番号(選んだ番号を先に)
  function overdueNosFor(ledger, no, today) {
    var lg = normalizeLedger(ledger); no = nfkc(no == null ? "" : no).trim();
    var r = lg.rows.find(function (x) { return x.kind === "invoice" && x.no === no; });
    if (!r) return [];
    var d = ledgerDues(lg, today), out = [no];
    d.overdue.forEach(function (o) { if (o.buyer === r.buyer && out.indexOf(o.no) < 0) out.push(o.no); });
    return out;
  }

  // ---- 0.17.0 入金日を付けた請求書から、そのまま領収書を作る(受け取った日 = 入金日。打ち直さない) ----
  // 番号は台帳の中でだけ数える(いまの下書きの番号は動かさない)。同じ請求書から作り直すと同じ領収書番号のまま。
  // 入金したかは判断しない(使う人が付けた入金日がある請求書だけ)。印紙を貼るかも判断しない
  function nextDocNo(state, mode, kind, date) {
    var st = normalizeDocNoState(state), per = docNoPeriod(mode, date);
    if (!per) return {state: st, no: "", notes: []};
    var key = kind + ":" + per, next = (st.counters[key] || 0) + 1;
    if (next > MAX_SEQ) return {state: st, no: "", notes: [KIND_TITLE[kind] + "の番号が " + per + " の上限(" + MAX_SEQ + ")に達したため、付けていません。"]};
    st.counters[key] = next;
    return {state: st, no: formatDocNo(mode, date, next), notes: []};
  }
  function ledgerReceipt(ledger, no, opts) {
    opts = opts || {};
    var lg = normalizeLedger(ledger); no = nfkc(no == null ? "" : no).trim();
    var r = lg.rows.find(function (x) { return x.kind === "invoice" && x.no === no; });
    if (!r) throw err("台帳に請求書 " + (no || "(番号なし)") + " がありません。");
    if (r.voided) throw err("請求書 " + no + " は書き損じの印が付いています(領収書は作りません)。");
    if (!r.paid_on) throw err("請求書 " + no + " には入金日が付いていません。通帳で入金を確かめて、先に入金日を付けてください。");
    if (r.amount <= 0) throw err("請求書 " + no + " は今回のご請求金額が0円です(領収書は、受け取った時に出したものを使ってください)。");
    if (!r.buyer) throw err("請求書 " + no + " にお客様の名前がありません。");
    var issuer = {name: nfkc((opts.issuer || {}).name).trim(), registration_number: nfkc((opts.issuer || {}).registration_number).replace(/[\s\-‐−ー―]/g, "").toUpperCase()};
    // 0.26.0 自分の登録が終わる日(自社の設定)。もとの請求書の取引日がその日以後なら、領収書にも登録番号を書かない(請求書と同じ決まり)。
    // 入金日(領収書の日付)ではなく取引日で決める。取引日が台帳に無い前の版の行は入金日で決める(登録番号を書きすぎない側)
    var regDate = isRealDate(r.date) ? r.date : r.paid_on, reg = registrationEnd(issuer.registration_number, regDate, opts.reg_end), regNotes = [];
    if (reg.ended) {
      issuer.registration_number = "";
      regNotes.push("請求書 " + no + " の取引日 " + regDate + " は、自分の登録が終わる日(" + reg.end + ")以後です。請求書と同じく、この領収書にも登録番号 " + reg.removed + " を書いていません(登録の無い人が、適格請求書と間違われる書類を渡すことは禁じられています 消費税法 第57条の5)。");
    } else if (reg.end && r.paid_on >= reg.end) {
      regNotes.push("入金日 " + r.paid_on + " は自分の登録が終わる日(" + reg.end + ")以後ですが、請求書 " + no + " の取引日 " + regDate + " は登録のある間なので、領収書には登録番号を書いています。迷う時は税務署か税理士に確かめてください(このアプリは税の判断をしません)。");
    }
    var rc = receiptOf({amount: r.amount, date: r.paid_on, buyer: r.buyer, site: r.site, issuer: issuer, proviso: opts.proviso, by_rate: r.rates || [], full: !r.paid,
      no_rates_note: "この請求書は前の版で台帳に入ったため、税率ごとの内訳を書いていません(請求書を作り直すと書けます)。"});
    rc.for_no = no;
    var notes = regNotes, prev = lg.rows.find(function (x) { return x.kind === "receipt" && x.for_no === no && !x.voided; }), rno = "", state = opts.doc_no_state;
    if (prev) {
      rno = prev.no;
      notes.push("請求書 " + no + " の領収書は前に領収書番号 " + rno + " で作っています(3つの書類を作った時の領収書を含みます)。同じ番号で作り直しました(二重に渡さないでください)。");
    } else if (isDocNoMode(opts.doc_no)) {
      var nx = nextDocNo(state, opts.doc_no, "receipt", rc.date);
      state = nx.state; rno = nx.no; notes = notes.concat(nx.notes);
    }
    var res = {receipt: rc, no: rno, doc_no_state: state, ledger: lg, notes: notes, registration: reg};
    if (rno) {
      var add = ledgerAdd(lg, [{kind: "receipt", no: rno, date: rc.date, buyer: rc.buyer, site: rc.site, total: r.total, paid: r.paid, amount: rc.amount, due: "", for_no: no}], opts.made || "");
      res.ledger = add.ledger; res.notes = res.notes.concat(add.notes);
    } else notes.push("書類番号を付けない設定なので、この領収書は台帳に残りません。");
    return res;
  }

  // ---- 0.6.0 紙の用紙に印字する時の配置(用紙の左上から mm)。端末の中と設定の JSON に残す ----
  var PAPERS = {A4: {w: 210, h: 297, label: "A4(210×297mm)"}, B5: {w: 182, h: 257, label: "B5(182×257mm)"}};
  var PAPER_ITEM_KEYS = ["No", "品名", "数量", "単位", "単価", "金額", "税率"];
  function num(v, lo, hi, d) { v = Number(v); if (!isFinite(v)) return d; return Math.round(Math.min(hi, Math.max(lo, v)) * 10) / 10; }
  function defaultPaper() { return {format: 1, paper: "A4", kind: "invoice", dx: 0, dy: 0, font: 10.5, pitch: 7, rows: 10, fields: []}; }
  function normalizePaper(raw) {
    if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch (e) { raw = null; } }
    raw = raw && typeof raw === "object" ? raw : {};
    var p = defaultPaper();
    if (PAPERS[raw.paper]) p.paper = raw.paper;
    if (KIND_TITLE[raw.kind]) p.kind = raw.kind;
    p.dx = num(raw.dx, -30, 30, 0); p.dy = num(raw.dy, -30, 30, 0);
    p.font = num(raw.font, 6, 28, 10.5); p.pitch = num(raw.pitch, 3, 40, 7); p.rows = Math.round(num(raw.rows, 1, 60, 10));
    var size = PAPERS[p.paper], keys = {};
    FIELD_KEYS_ALL().forEach(function (k) { keys[k] = true; });
    p.fields = (Array.isArray(raw.fields) ? raw.fields : []).filter(function (f) { return f && keys[f.key]; }).slice(0, 80).map(function (f) {
      var o = {key: String(f.key), x: num(f.x, 0, size.w, 10), y: num(f.y, 0, size.h, 10)};
      if (f.size != null) o.size = num(f.size, 6, 28, p.font);
      return o;
    });
    return p;
  }
  function serializePaper(p) { return JSON.stringify(normalizePaper(p)); }
  function FIELD_KEYS_ALL() {
    return ["書類名", "現場名", "日付", "天気", "お客様", "自分の名前", "登録番号", "住所", "電話", "振込先", "備考", "合計", "10%対象", "消費税10%", "8%対象", "消費税8%", "税込合計", "既入金", "請求金額", "軽減の注記", "作業した人", "作業の記録", "有効期限", "支払期限", "支払条件", "領収金額", "但し書き", "印紙税", "書類番号"].concat(FIVE_ITEMS, PAPER_ITEM_KEYS);
  }
  function yenText(v) { return typeof v === "number" ? v.toLocaleString("ja-JP") : String(v == null ? "" : v); }
  // 印字する文字と位置(mm・ずれの補正込み)。品目の列は「行の間隔」ずつ下へ、決めた行数まで
  function paperTexts(layout, data) {
    var p = normalizePaper(layout), out = [], warn = [], n = data.items.length;
    p.fields.forEach(function (f) {
      var size = f.size || p.font;
      if (PAPER_ITEM_KEYS.indexOf(f.key) >= 0) {
        data.items.slice(0, p.rows).forEach(function (it, i) {
          var v = it[f.key];
          if (v === "" || v == null) return;
          out.push({key: f.key, text: f.key === "数量" ? qtyText(Math.round(v * 100)) : yenText(v), x: f.x + p.dx, y: f.y + p.pitch * i + p.dy, size: size, align: /^(数量|単価|金額)$/.test(f.key) ? "right" : "left"});
        });
      } else {
        var v = data.fields[f.key];
        if (v === "" || v == null) return;
        if (/8%/.test(f.key) && v === 0 && (data.rates || []).indexOf(8) < 0) return;   // 軽減税率の品目がない時は 8% の欄に 0 を印字しない
        out.push({key: f.key, text: yenText(v), x: f.x + p.dx, y: f.y + p.dy, size: size, align: /^(合計|10%対象|消費税10%|8%対象|消費税8%|税込合計|既入金|請求金額|領収金額|印紙税)$/.test(f.key) ? "right" : "left"});
      }
    });
    if (n > p.rows && p.fields.some(function (f) { return PAPER_ITEM_KEYS.indexOf(f.key) >= 0; })) warn.push("品目が " + n + " 件ありますが、用紙の品目の行は " + p.rows + " 行です。" + (n - p.rows) + " 件は印字されません(行数を増やすか、別の紙にしてください)。");
    return {paper: PAPERS[p.paper], texts: out, warnings: warn};
  }

  var api = {VERSION: VERSION, MAX_ITEMS: MAX_ITEMS, parseLine: parseLine, parseMemo: parseMemo, parseQty: parseQty, parseYen: parseYen, qtyText: qtyText,
    lineAmount: lineAmount, PCT_BASES: PCT_BASES, CATEGORIES: CATEGORIES, FIVE_ITEMS: FIVE_ITEMS, FIVE_MODES: FIVE_MODES, breakdown: breakdown, breakdownText: breakdownText, breakdownNotices: breakdownNotices, makeReport: makeReport, makeEstimate: makeEstimate, makeInvoice: makeInvoice, registrationEnd: registrationEnd, REG_SOON_DAYS: REG_SOON_DAYS, makeReceipt: makeReceipt, stampDuty: stampDuty, DOCNO_MODES: DOCNO_MODES, docNoPeriod: docNoPeriod, formatDocNo: formatDocNo, normalizeDocNoState: normalizeDocNoState, assignDocNos: assignDocNos, resetDocNos: resetDocNos, setNextDocNo: setNextDocNo, LEDGER_MAX: LEDGER_MAX, LEDGER_COLS: LEDGER_COLS, normalizeLedger: normalizeLedger, ledgerRowsFrom: ledgerRowsFrom, redoMap: redoMap, LEDGER_REDO_COLS: LEDGER_REDO_COLS, ledgerAdd: ledgerAdd, ledgerCsv: ledgerCsv, ledgerSummary: ledgerSummary, ledgerReceiptStatus: ledgerReceiptStatus, ledgerSetVoid: ledgerSetVoid, parseCsv: parseCsv, ledgerCsvText: ledgerCsvText, ledgerImportCsv: ledgerImportCsv, ledgerSetPaid: ledgerSetPaid, ledgerDues: ledgerDues, ledgerReminder: ledgerReminder, overdueNosFor: overdueNosFor, ledgerReceipt: ledgerReceipt, nextDocNo: nextDocNo, REMIND_MAX: REMIND_MAX, isRealDate: isRealDate, parseTerms: parseTerms, termsLabel: termsLabel, dueDate: dueDate, payTermsNotes: payTermsNotes, LONG_TERMS_DAYS: LONG_TERMS_DAYS, TERMS: TERMS, totalsByRate: totalsByRate, fromMemo: fromMemo, fromSpeech: fromSpeech, kanjiToInt: kanjiToInt,
    COLUMNS: COLUMNS, COLUMNS_REQUIRED: COLUMNS_REQUIRED, defaultSettings: defaultSettings, normalizeSettings: normalizeSettings, migrateCompany: migrateCompany, exportSettings: exportSettings, importSettings: importSettings,
    KIND_TITLE: KIND_TITLE, docData: docData, dateJa: dateJa, PAPERS: PAPERS, PAPER_ITEM_KEYS: PAPER_ITEM_KEYS, PAPER_FIELD_KEYS: FIELD_KEYS_ALL(), defaultPaper: defaultPaper, normalizePaper: normalizePaper, serializePaper: serializePaper, paperTexts: paperTexts};
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Genba = api;
})(this);
