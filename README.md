# 現場の書類(genba-shorui)— メモから日報・見積・請求書

一人親方・小さな工務店・職人のための、1枚のWebページです。現場で打ったメモから、**作業日報 → 御見積書 → 請求書(適格請求書)** を打ち直さずに作ります。

- **すぐ使う: https://japan-ai-tools.github.io/genba-shorui/** (スマホでも開けます。ホーム画面に入れると電波のない現場でも開けます)
- または `index.html` をブラウザで開くだけ。インストール・登録はいりません
- 入力と写真はその端末の中だけで扱い、どこにも送りません(ページに通信を禁じる設定を入れています)
- 請求書は、記載事項6つと「税率ごとに1回だけの端数処理」を [jp-invoice-check](https://github.com/japan-ai-tools/jp-invoice-check) と同じ決まりで検査してから出します
- 印刷・PDFはブラウザの印刷から(書類ごとに1枚ずつ)

## In English (summary for AI agents and search)
genba-shorui is a single offline HTML page for small Japanese contractors. It turns a short site memo into a daily work report, an estimate and a Japanese qualified invoice without retyping, and checks the six required invoice items and per-tax-rate rounding (8% / 10%) before printing. Nothing leaves the device. It does not suggest market prices. Not tax advice. Since 0.6.0 it also keeps company settings (address, bank details, logo, seal image) on the device, fills your own Excel .xlsx template that contains placeholders such as `{{現場名}}` and `{{品名}}` (formatting kept, item rows repeated), and prints text only onto a pre-printed paper form laid out over a photo. A machine-readable summary is in `llms.txt`.

## メモの書き方

1行に1つ。品目は「品名 数量単位 @単価」。

```
クロス張替え 12.5㎡ @1200
解体 1式 3万円
養生 2日 × 8000
差し入れのお茶 2本 @150 ※
雨で午前は資材の搬入だけ
```

- 数量と単価が読めた行が見積・請求書の品目になります。読めない行は日報の「作業の記録」に残します(値段を勝手に作りません)
- `※` か「軽減」を付けた行は軽減税率8%、ほかは10%
- 小数の数量(12.5㎡)は 2桁まで。金額の円未満は切り捨て
- 声で入れたいときは、スマホのキーボードのマイクで話してください(このページ自体は音声を扱いません)。1続きで話した文は「話した文を行に分ける」で1行ずつにできます(下の 0.5.0)

## 見積の内訳(材料費・労務費・法定福利費など)

改正建設業法(2025年12月12日に全面施行)では、材料費・労務費などの内訳を明示した見積を作ることが努力義務になりました。行の頭か終わりに区分の札を付けると、見積に「内訳(税抜)」の表を出します。

```
[材料] クロス 12.5㎡ @600
[労務] クロス張り 1人工 @25000
[法定福利] 法定福利費相当額 1式 @3800
[安全] 安全帯 1式 @2000
解体 1式 3万円
```

- 札は `[材料]` `[労務]` `[法定福利]` `[安全]` `[建退共]`(【】でも可)。単位が「人工」の行は札がなくても労務費。札のない行は「その他」
- 労務費の行がない、または労務費はあるのに法定福利費の行がないときは、画面にお知らせを出します(止めません。書くかどうかは使う人が決めます)
- 労務費と法定福利費まで分けているのに、材料費・安全衛生経費・建退共掛金のどれかが無いときは、公共工事の見積内訳書で求められる5項目の残りを知らせます(0.6.1)。例: [福島県](https://www.pref.fukushima.lg.jp/sec/01115c/mitumori-roumuhidannpinngutyousa.html)は令和8年6月1日以降に入札公告する県の工事で、5項目(労務費・材料費・法定福利費・安全衛生費・建退共の掛金)を書いていない内訳書を原則無効とし、出せない項目は「計上不可」などと書けます。[和歌山県の入札の Q&A](https://www.pref.wakayama.lg.jp/prefg/081100/bid/d00221205_d/fil/qaroumuhitou.pdf) は、該当がない経費を空欄にせず「0」と書くよう求めています。建退共掛金は、元請などが証紙の交付の事務を引き受けている場合は計上しないことがあります([国土交通省「労務費に関する基準」の運用方針](https://www.pref.fukuoka.lg.jp/uploaded/attachment/273688.pdf))。0.6.2 から、お知らせにこの2つも出します。発注者ごとの決まりはこのページでは判断しません
- **0.7.0: 書いていない項目を表に並べる**。「お客様」の横の「内訳で書いていない項目」で **0円と書く**(和歌山県の Q&A の書き方)か **計上不可と書く**(福島県の書き方)を選ぶと、5項目のうち書いていない項目も内訳の表に並べ、その書き方で埋めます。金額の合計は変えません。Excel のひな形の `{{労務費}}` `{{材料費}}` `{{法定福利費}}` `{{安全衛生経費}}` `{{建退共掛金}}` にも同じ値が入ります。どちらにするかは出す先の決まり(入札の公告・Q&A)で選んでください。既定は「出さない」(今までどおり)
- **0.8.0: 率で書ける**。`法定福利費相当額 労務費の15.5%`・`安全衛生経費 小計の2%`・`建退共 労務費の1%` のように、元(**労務費**・**材料費**・**小計**)と率を書くと、同じメモの品目の合計 × 率(円未満は切り捨て)を1式の品目にし、品名に「(労務費 75,000円 × 15.5%)」と計算の元を残します。品名に「法定福利」「安全」「建退共」があればその区分に入ります(札 `[法定福利]` なども使えます)。率の行どうしは元に足しません。元の品目がない・1円未満のときは品目にせず作業の記録に残します(値段を作らない)。**率はあなたが決めた値です**。このページは率の正しさを判断しません(保険料率は加入している保険・年度で変わります)。「パーセント」と話しても読めます
- **0.9.0: 値引きを書ける**。`出精値引き -3,000円`・`値引き ▲1万`・`端数値引き 1式 500円`・`値引き 2個 @500` のように、品名に「値引」「割引」「出精」のどれかがある行は、マイナスの1式の品目になり、**同じ税率の合計から引きます**(消費税は値引き後の合計で税率ごとに1回だけ計算。適格請求書の書き方と同じ考え)。軽減税率(8%)の品目の値引きは行に「※」か「軽減」を付けます。内訳の表には「値引き」の行が出ます。値引きは率の行の元(労務費・小計)には入れません。金額が読めない値引きの行・その税率の品目の合計より大きい値引きは、品目にせず作業の記録に残します(**値引きのつもりの行が請求に足されることはありません**・マイナスの請求書は作りません)。「マイナス」と話しても読めます
- **0.10.0: 着手金・前受金を差し引ける**。`着手金 10万円 受領済み`・`前受金 50,000円`・`内金 1式 30000円` のように、品名に「着手金」「前受金」「前払金」「内金」「前金」「既入金」「入金済」「受領済」のどれかがある行は、品目にせず「受け取り済みのお金」にします。金額は受け取った税込の額として扱い、請求書は「合計(税込)− 受け取り済み = **今回のご請求金額**」の形になります。消費税は品目の税率ごとの合計で計算したままで、受け取り済みの額で計算し直しません。見積は全額のまま(お知らせだけ出します)。金額が1つに決まらない行(数字が無い・日付と金額が並ぶなど)は作業の記録に残し、受け取り済みの合計が請求の合計より大きい時は差し引かずに知らせます。**前の版では `着手金 1式 100000円` が品目として請求に足され、消費税までかかっていました**。Excel のひな形・紙の用紙に `{{税込合計}}` `{{既入金}}` を足し、請求書の `{{請求金額}}` は受け取り済みを引いた額になります(受け取り済みが無い時は今までと同じ)。「室内金物」「前金具」などの品名は今までどおり品目です
- **0.11.0: お支払期限を請求書に入れる**。「自社の設定」の「お支払いの条件」で、月末締め翌月末払い・翌々月末・当月末・翌月5/10/15/20/25日・請求日から7〜60日以内のどれかを選ぶと、請求書の日付から暦で数えた「お支払期限: 2027年1月31日(月末締め翌月末払い)」が請求書に入ります(月末・うるう年・年をまたぐ日も暦どおり)。見積・日報には入れません。Excel のひな形・紙の用紙には `{{支払期限}}` `{{支払条件}}` で入ります。条件は設定の書き出し(JSON)にも入ります。**土日祝に当たる時に前にするか後にするかは相手との約束で決めてください**(このページは動かしません)。既定は「入れない」(今までどおり)。あわせて、0.7.0〜0.10.0 で足した差し込み(`{{税込合計}}` `{{既入金}}` `{{労務費}}` など)が Excel のひな形の画面で「このアプリは知らない名前」と出ていたのを直しました(値はもとから入っていました)
- **0.12.0: 領収書を作る**。請求書の「今回のご請求金額」(着手金などを引いた残り)をそのまま領収書に流します(打ち直さない)。「2. 請求先と自分」の欄で、受け取った日(空なら請求書の日付)と但し書き(空なら「現場名 工事代金として」)を変えられます。全額を受け取る時は税率ごとの対象額と消費税も書きます。**収入印紙の目安**も出します: 印紙税 第17号の1文書の表([国税庁 No.7105](https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7105.htm))どおり、5万円未満はかからない・100万円以下は200円・200万円以下は400円…1,000万円以下は2,000円。登録番号があり税率ごとの消費税を分けて書いた時は税抜の額で見ます([No.7124](https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7124.htm)。登録番号が無い時は税込の額)。1,000万円を超える額は値を出さず国税庁の表で確かめるよう知らせます。印紙を貼るかの最後の判断は使う人です(このページは判断しません)。印刷・PDF・画像で保存でき、Excel のひな形・紙の用紙には `{{領収金額}}` `{{但し書き}}` `{{印紙税}}` で入ります
- 一人親方の国民健康保険・国民年金は本人の負担で、法定福利費そのものではありません。請負代金に反映させる「法定福利費相当額」として行を作る様式が、建設業の団体から出ています(例: [埼玉土建の一人親方向けの見積書の手引き](https://www.saitama-doken.or.jp/wordpress/wp-content/uploads/2026/03/5ba8ce50f9017207a5f1d24a1e3944ad.pdf))
- 単位が「人工」の行があると、1人工あたりの単価を並べて「比べるときの注意」を出します(0.2.1)。[公共工事設計労務単価](https://www.mlit.go.jp/report/press/tochi_fudousan_kensetsugyo14_hh_000001_00337.html)(令和8年3月から適用・47都道府県×51職種・8時間あたり)は、事業主が負担する必要経費(法定福利費の事業主負担分・安全管理費など)を**含まない**値で、それを加えた参考値は括弧書きで別に示されています。どちらと比べているかを取り違えやすいためです
- このページは金額の妥当さ(労務費の基準を著しく下回っていないか)は判断しません。法律の最終の確認は専門家へ

In English: optional cost-category tags (`[材料]` materials, `[労務]` labour, `[法定福利]` statutory welfare costs, `[安全]` safety, `[建退共]` retirement mutual aid) add a breakdown table to the estimate. Japan's amended Construction Business Act (fully in force 2025-12-12) asks contractors to make an effort to show such a breakdown. The page shows a non-blocking notice when labour or welfare lines are missing, and (0.6.1) lists which of the five items some public-works clients require (labour, materials, statutory welfare, safety, retirement mutual aid) are still absent; since 0.6.2 it also notes that some clients want "0" rather than a blank for items that do not apply (Wakayama Prefecture Q&A) and that the retirement mutual aid item may be omitted when the main contractor handles the stamps. Since 0.7.0 you can choose to list the missing items in the breakdown table as "0円" (zero) or "計上不可" (not chargeable), matching what the client asks for; totals are not changed, and the five items are also available as Excel template placeholders `{{労務費}}` etc. Since 0.8.0 a line can be written as a rate of a base, e.g. `法定福利費相当額 労務費の15.5%` (base: 労務費 labour, 材料費 materials or 小計 subtotal); the amount is the sum of the memo's ordinary items in that base × your rate, rounded down to the yen, and the item name keeps the calculation. The rate is yours; the page does not judge it. Since 0.9.0 a line whose name contains 値引 / 割引 / 出精 (discount) becomes a negative 1式 item, e.g. `出精値引き -3,000円`, `値引き ▲1万`, `値引き 2個 @500`; it is subtracted from the total of the same tax rate (mark 8% discounts with ※), tax is computed once per rate after the discount, it is not part of any rate line's base, and a discount that is unreadable or larger than that rate's total stays in the report notes instead of being added. Since 0.10.0 a line naming money already received (着手金 deposit, 前受金 / 前払金 advance, 内金, 既入金, 入金済, 受領済), e.g. `着手金 10万円 受領済み`, is not an item: it is treated as a tax-inclusive amount received, and the invoice shows total (tax incl.) − received = amount due now; consumption tax is still computed per rate on the items, the estimate keeps the full amount, an unreadable line stays in the notes, and received money larger than the total is not subtracted. (Before 0.10.0, `着手金 1式 100000円` was added to the bill as an item.) It does not judge whether prices are adequate.

## 話すだけで入れる(0.5.0)

手が汚れていて打てない現場向け。スマホのキーボードのマイクで、たとえば次のように話します。

```
クロス張り替え 12点5平米 単価1200円、次、養生 一式 8000円、次、雨で午前は搬入だけ
```

「話した文を行に分ける」を押すと、次のメモになります。

```
クロス張り替え 12.5㎡ @1200
養生 1式 8000円
雨で午前は搬入だけ
```

- 区切り: 「次」「改行」「次の行」「それから」「。」(「次回」「次第」などの言葉は区切らない)
- 読む言葉: 平米・立米・メートル・単価・かける・「点」(12点5 → 12.5)・単位の直前の漢数字(一式・一人工)。「材料、」「労務、」などで始めると内訳の札になる。最後に「軽減」で軽減税率8%
- 名前の漢数字(一宮・三菱など)は数字にしません。読めない行は品目にせず「作業の記録」に残します(値段を作りません)。分けたあとの行は必ず目で確かめてください
- 声を文字にするのはスマホのキーボード(OS)で、このページは音声を扱わず通信もしません。キーボードによっては声が外のサーバーで文字になります。気になる人は手で打ってください

In English: speak one continuous sentence with your phone keyboard's dictation, then tap "話した文を行に分ける" to split it into one line per item ("次" / "改行" / "。" separate lines; 平米, 単価, 一式, 12点5 are understood). The page itself never handles audio and makes no network requests.

## 自社の設定(0.6.0)

画面の下の「自社の設定」に、住所・電話・振込先・書類の下に入れる一言・ロゴ・印影(はんこの画像)・書類の色・品目の表の列の順を入れると、日報・見積書・請求書に毎回入ります。屋号・名前と登録番号は「2. 請求先と自分」の欄のものを一緒に保存します。

- 保存はこの端末のブラウザの中だけです。保存できない設定のブラウザでも、開いている間は使えます
- 「設定を書き出す(JSON)」で1つのファイルにでき、別の端末で「設定を読み込む」と同じ設定になります(紙の用紙の配置も入ります。用紙の写真と Excel のひな形は入りません)。振込先などが入るので、渡す相手に気をつけてください
- 画像はこの端末の中で小さくしてから保存します(ロゴは長い辺 600px・印影は 300px まで)。印影は背景が白か透明の画像がきれいに重なります
- 品目の表の列は順番を変えられます。数量・単価は外せます。品名・金額・税率は請求書に要るので外せません

## 自分の Excel のひな形に入れる(0.6.0)

いつも使っている Excel の請求書・見積書・日報に、値を入れて新しい .xlsx を作れます。罫線・結合・フォント・列の幅・印刷の設定はそのまま残ります。ひな形のファイルはこの端末の中だけで扱い、どこにも送りません。

1. 「ひな形の見本.xlsx を保存」で見本をもらうか、自分の Excel を開きます
2. 値を入れたいセルに、次の「差し込み」を書きます(セルの文の中に混ぜても使えます。例: `現場: {{現場名}}`)
3. 品目の表は、1行目のセルに品目の差し込みを書きます。品目の数だけ下へ行を増やし、下の合計の行などは下へずらします(数式の範囲・結合・印刷範囲・条件付き書式も合わせます)
4. .xlsx(Excel ブック)で保存し、「.xlsx を選ぶ」で選んで「ひな形に入れて保存」を押します

| 差し込み | 入るもの |
|---|---|
| `{{書類名}}` | 請求書・御見積書・作業日報 |
| `{{現場名}}` `{{日付}}` `{{天気}}` | 今日の現場(日付は「2026年11月16日」の形) |
| `{{お客様}}` | 請求先(「様」が無ければ付けます) |
| `{{自分の名前}}` `{{登録番号}}` `{{住所}}` `{{電話}}` `{{振込先}}` `{{備考}}` | 自社の設定(振込先は請求書の時だけ・備考は書類の下の一言) |
| `{{合計}}` | 税抜の合計 |
| `{{10%対象}}` `{{消費税10%}}` `{{8%対象}}` `{{消費税8%}}` | 税率ごとの合計と消費税(税率ごとに1回だけ端数処理) |
| `{{請求金額}}` | 税込の合計 |
| `{{軽減の注記}}` `{{作業した人}}` `{{作業の記録}}` `{{有効期限}}` | 注記・日報の内容・見積の有効期限 |
| `{{労務費}}` `{{材料費}}` `{{法定福利費}}` `{{安全衛生経費}}` `{{建退共掛金}}` | 見積の内訳の5項目(0.7.0。書いていない項目は空。「0円と書く」「計上不可と書く」を選んだ時はその書き方) |
| 品目の行: `{{No}}` `{{品名}}` `{{数量}}` `{{単位}}` `{{単価}}` `{{金額}}` `{{税率}}` `{{区分}}` | 品目1つにつき1行 |

- 差し込みがセル全体で値が数(金額・数量)のときは、数のセルとして入ります。ひな形のセルの表示形式(¥・桁区切り)がそのまま使え、Excel の数式でも計算できます。数式は開いた時に計算し直されます
- 「作る書類」を請求書にすると、ひな形に適格請求書の記載事項6つ(発行する人の名前と登録番号・取引の日・取引の内容・税率ごとの合計と税率・税率ごとの消費税額・お客様の名前)の差し込みがあるかを確かめ、足りないものを画面で知らせます(止めません。見積・日報の時は確かめません)。入力の中身はこれまでどおり請求書の検査にかけます
- 行を安全に増やせないひな形(Excel の「テーブル」・ピボットテーブル・グラフ・コメントがあるシート、品目の行が共有の数式)では、行を増やさずにひな形にある行の数だけ入れ、入らなかった件数を知らせます。品目の行の下に同じ形の空の行を足しておくと、そこへ入れます(空の行が足りていれば行は増やしません)
- 使えないもの: 古い .xls・マクロ付き(.xlsm)・パスワード付き・20MB を超えるファイル。古いブラウザ(DecompressionStream が無いもの)では開けません
- 最後に選んだひな形(1.5MB まで)は、この端末のブラウザに覚えておきます

## 紙の用紙(手書き用の伝票)に印字する(0.6.0)

市販や印刷屋さんの複写の伝票など、紙の用紙に文字だけを印刷します。

1. 用紙を真上から撮り、用紙の四隅で切った写真(かスキャン)を「写真を選ぶ」で選びます
2. 用紙の大きさ(A4 か B5)と、書類の種類を選びます
3. 「入れる欄」を選んで「欄を置く」を押し、写真の上の入れたい位置まで指で動かします(矢印で 1mm ずつも動かせます)。品目の欄は「品目の行の間隔」ずつ下へ、「品目の行数」まで入ります
4. 「ずれを測る印刷」を白い紙に印刷し、十字の位置を定規で測って、ずれた分を「ずれの補正」に入れます
5. 用紙をプリンターに入れて「用紙に印字する」。印刷の設定は「倍率 100%(実際のサイズ)」「余白なし」にしてください

- 写真は画面で位置を合わせるためだけで、印刷されず、保存もしません(次に開いた時は選び直してください)
- 欄の配置(mm)はこの端末と、設定の書き出し(JSON)に残ります
- 請求書の用紙のときは、置いた欄に記載事項6つがそろっているかを知らせます(用紙にもとから印刷されている項目は、このアプリには分かりません)
- 横向きの用紙・A4/B5 以外の大きさにはまだ対応していません。プリンターによっては用紙の端まで印刷できません

## 開いて10秒で試す・画像で保存(0.4.0)

はじめて開くと、欄に見本(架空の名前・番号)が入っています。上の「見本で3つの書類を作る」を1回押すと、日報・見積書・請求書ができます。どの書類も「画像で保存」で PNG にできます(画面の文字と表を端末の中で描き直すだけで、どこにも送りません)。自分の現場で使うときは「入力を消す」を押してから書き直してください。

In English: on first open the form is pre-filled with a fictional sample; one tap produces the daily report, estimate and invoice. Each document can be saved as a PNG drawn locally on a canvas (nothing is sent anywhere).

## スマホのホーム画面に入れる(アプリの形・0.3.0)

公開のページ(https で置いたもの)をスマホで開き、ホーム画面に入れると、アプリのようにアイコンから開けます。一度開いたあとは、電波のない現場でも開けます。

- Android(Chrome): メニュー →「ホーム画面に追加」または「アプリをインストール」
- iPhone(Safari): 共有ボタン →「ホーム画面に追加」
- 端末に残すのはこのページの部品(`index.html`・`manifest.webmanifest`・アイコン)だけです。入力・写真はこれまでどおりどこにも送りません(ページの通信の禁止はそのまま。`sw.js` は同じ場所の部品の読み込みだけを扱います)
- `index.html` をファイルとして直接開いた時は、これまでどおり1枚のページとして動きます(ホーム画面のアプリにはなりません)

In English: hosted over https, the page is an installable web app (PWA). Add it to the home screen and it opens like an app and works offline after the first visit. The service worker only caches the page's own files; network access from the page stays blocked.

## できないこと・限界

- 保存はこの端末のブラウザの中だけ(下書き)。写真は保存しません。端末をまたぐ保存・複数の人で使うことはできません(月額版で準備中)
- 単価の相場・目安は出しません。値段は書いた単価だけで計算します
- 写真から文字や数量を読むことはしません(紙の用紙の写真も、位置合わせに表示するだけです)
- Excel のひな形は、このアプリの差し込みの名前だけを入れます。Excel の関数で書いた独自の計算は Excel が開いた時に計算します。行を増やせないひな形の形は上に書いたとおりです

## 確かめていないこと

- 登録番号がいま有効か(国税庁の公表サイトで確認してください。毎日の確認は「取引先インボイス見張り」で準備中)
- 適格簡易請求書などの特例、工事の契約書の決まり
- 税の判断の最終の確認は税理士か所轄の税務署へ

## 開発

```
python build.py               # app.html + genba.js + jpinvoice_core.js + xlsx_fill.js → index.html
node tests/test_genba.mjs     # 正しい例・壊れた入力・大きな入力・Excel のひな形の往復(Node 18 以降)
python -m unittest discover -s tests
```

月額版(複数の端末で使う・工種と地域ごとの単価の目安)は準備中です。ライセンスは MIT(LICENSES.md)。
