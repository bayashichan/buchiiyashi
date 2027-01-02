/* =====================================================================
   出展者紹介（/exhibitors/）

   申込データのうち公開用の項目だけを Worker から読み、一覧にする。
   （内容確認ページ /confirm/ と同じ入口。GAS の PUBLIC_EXHIBITOR_FIELDS にある項目だけが返る）

   決まりごと
   - 出展者が書いた文字は、必ず textContent で入れる（HTMLとして解釈させない）。
   - リンクは http / https で始まるものだけを出す。書き方が崩れていて行き先が
     はっきりしないものは出さない（推測でつながない）。
   - 氏名・メール・電話・住所は、もとのデータに入っていない。項目を足さない。
   - 写真は、Workerが公開用に写したもの（photo）だけを出す（worker/src/exhibitor-photos.js）。
     申込時に保存した写真そのもののURLは使わない（Driveのファイル名が氏名なので、URLから氏名が分かる）。
     写真は切らず、傾けず、もとの縦横比のまま出す（枠の大きさは festa.css）。
   - 席番号は、申込シートの「座席番号」に入ったものがそのまま出る（入るまでは何も出ない）。
   - 名前の一覧は、いま出ている出展者だけを、下の一覧と同じ順で並べる。
   - 計測には出展名を送らない（押した場所の種類だけ）。
   ===================================================================== */
(function () {
  "use strict";

  var API = "https://buchiiyashi-festa-form.wakaossan2001.workers.dev/api/public/exhibitor-data";

  /* ---------------------- 公開の切り替え ----------------------
     公開する開催回。空のあいだは「準備中」と出し、一覧は読み込まない。
     公開するときに "第7回" のように入れる（管理画面の「開催回」と同じ書き方）。
     次の開催回に切り替わると、ここを書き換えるまで自動で「準備中」に戻る
     （申込が数件しかない時期の一覧を、そのまま見せないため）。
     下書きの確認は、URLの最後に ?preview=1 を付ける（確認用の切り替えで、隠すためのものではない）。 */
  var OPEN_ROUND = "";
  var PREVIEW = /[?&]preview=1(?:&|$)/.test(location.search);

  /* ---------------------- 会場図 ----------------------
     会場図（座席の配置図）ができたら、画像を exhibitors/ に置き、その場所をここに書く。
     書くと、一覧の上に「会場図を見る」が出る。空のあいだは何も出ない。
     例： var MAP_IMAGE = "/exhibitors/map.jpg";
     画像を差し替えたときは、名前を変える（map-2.jpg など）。同じ名前のままだと、
     見る人の端末に前の画像が残ることがある。
     氏名が入った図は置かない（出展名と席番号だけの図にする）。 */
  var MAP_IMAGE = "";

  /* 出展カテゴリの並び順。申込フォームで選ぶもの（apply/config.json の categories）と同じ順。
     ここにない言葉がデータにあれば、後ろに足す。 */
  var CATEGORY_ORDER = ["占い・スピリチュアル", "ボディケア・美容", "物販", "飲食"];

  /* 相談したいことの並び順。申込フォーム（apply/index.html の specialtyGenre）と同じ順。
     ここにない言葉がデータにあれば、後ろに足す。 */
  var GENRE_ORDER = [
    "恋愛・パートナーシップ", "家族・子育て", "仕事・キャリア", "人間関係",
    "お金・豊かさ", "こころ・メンタル", "からだ・エネルギー", "自己探求・スピリチュアル"
  ];

  /* リンクの行き先から出す名前。申込時に選ばれた種類は、行き先と合っていないことがある
     （Instagram のURLが「HP」になっているなど）ので、URLから決める。 */
  var LINK_NAMES = [
    [/(^|\.)(instagram\.com|instagr\.am)$/, "Instagram"],
    [/(^|\.)(lin\.ee|line\.me)$/, "公式LINE"],
    [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, "Facebook"],
    [/(^|\.)(youtube\.com|youtu\.be)$/, "YouTube"],
    [/(^|\.)(ameblo\.jp|ameba\.jp)$/, "アメブロ"],
    [/(^|\.)tiktok\.com$/, "TikTok"],
    [/(^|\.)(x\.com|twitter\.com)$/, "X"],
    [/(^|\.)(note\.com|note\.mu)$/, "note"],
    [/(^|\.)(lit\.link|linktr\.ee|1link\.jp|instabio\.cc|linkfly\.to)$/, "リンク集"]
  ];
  /* http:// を書き忘れたURLを直すのは、行き先が上の一覧にあるか、よくある末尾のときだけ。
     「name.salon」のようなSNSのIDを、サイトのURLと取り違えないため。 */
  var COMMON_TLD = /\.(com|jp|net|org|info|me|ee|link|in|site|shop|biz|online|tokyo|co)$/;

  /* 写真を読んでよい入口（Workerが公開用の写しを返すところ。worker/src/exhibitor-photos.js）。
     これ以外のURLが届いても、写真として出さない。 */
  var PHOTO_BASE = "https://buchiiyashi-festa-form.wakaossan2001.workers.dev/api/public/exhibitor-photo/";

  function $(id) { return document.getElementById(id); }
  var page = $("page"), list = $("list"), state = $("state"), empty = $("empty");
  var q = $("q"), reserve = $("reserve");
  var cats = $("cats"), genres = $("genres");
  var count = $("count"), clear = $("clear"), stale = $("stale");
  var toc = $("toc"), tocList = $("tocList"), tocCount = $("tocCount");
  var items = [];
  var pickedCat = "";       // 選んでいる出展カテゴリ（1つ。空は「すべて」）
  var pickedGenres = [];    // 選んでいる「相談したいこと」（いくつでも。どれかに当てはまれば出す）

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  /* ---------------------- 文字の整え方 ---------------------- */
  // 前後の空白と、3行以上続く空行を詰める。中身は書き換えない。
  function tidy(value) {
    return String(value === undefined || value === null ? "" : value)
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t\u3000]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  // 探すときの比べ方。全角と半角、大文字と小文字、ひらがなとカタカナを同じとみなす。
  function norm(value) {
    var s = String(value === undefined || value === null ? "" : value);
    if (s.normalize) s = s.normalize("NFKC");
    return s.toLowerCase().replace(/[\u30a1-\u30f6]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0x60);
    });
  }

  function splitGenres(value) {
    return tidy(value).split(/[、,，\n]+/).map(function (g) { return g.trim(); }).filter(Boolean);
  }

  /* ---------------------- リンク ---------------------- */
  function linkName(host) {
    for (var i = 0; i < LINK_NAMES.length; i++) {
      if (LINK_NAMES[i][0].test(host)) return LINK_NAMES[i][1];
    }
    return "ホームページ";
  }

  // 書かれた文字から、開いてよいURLを1つ取り出す。取り出せなければ null。
  function cleanUrl(raw) {
    var s = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!s) return null;
    var text = "";
    // 文の途中にURLがある書き方（「HP:https://…」「アカウント名 https://…」）は、最初のURLだけを使う。
    var found = /https?:\/\/[^\s\u3000]+?(?=https?:\/\/|[\s\u3000]|$)/i.exec(s);
    if (found) {
      text = found[0];
    } else if (/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(s)) {
      // 「instagram.com/…」のように、http:// を書き忘れたもの。
      var host = s.split("/")[0].toLowerCase().replace(/^www\./, "");
      if (linkName(host) === "ホームページ" && !COMMON_TLD.test(host)) return null;
      text = "https://" + s;
    } else {
      return null;
    }
    var url;
    try { url = new URL(text); } catch (e) { return null; }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    if (url.hostname.indexOf(".") === -1) return null;
    return url;
  }

  function cleanLinks(links) {
    var out = [], seen = {}, used = {};
    if (!Array.isArray(links)) return out;
    links.forEach(function (link) {
      var url = cleanUrl(link && link.url);
      if (!url || seen[url.href]) return;
      seen[url.href] = true;
      var name = linkName(url.hostname.toLowerCase().replace(/^www\./, ""));
      used[name] = (used[name] || 0) + 1;
      // 同じ種類が2つ以上あるときは、2つ目から番号を付ける。
      out.push({ href: url.href, name: name, label: used[name] > 1 ? name + " " + used[name] : name });
    });
    return out;
  }

  /* ---------------------- 写真 ---------------------- */
  // 公開用の写真のURL。決めた入口の、決めた形のものだけを通す。
  var PHOTO_NAME = /^[0-9a-f]{16}\/[0-9a-f]{40}$/;
  function cleanPhoto(raw) {
    var s = String(raw === undefined || raw === null ? "" : raw).trim();
    if (s.indexOf(PHOTO_BASE) !== 0) return "";
    return PHOTO_NAME.test(s.slice(PHOTO_BASE.length)) ? s : "";
  }

  /* ---------------------- 並び順 ----------------------
     席番号が入っている出展者は席番号の順。入っていないあいだは、日ごとに変わる順にする
     （申込順のままだと、いつも同じ出展者が一番下になるため）。同じ日のうちは同じ順で出る。 */
  function dailySeed() {
    var d = new Date(Date.now() + 9 * 60 * 60 * 1000);  // 日本時間の日付
    return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
  }
  function shuffled(arr, seed) {
    var a = arr.slice(), s = seed | 0;
    function rand() {
      s = (s + 0x6D2B79F5) | 0;
      var t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }
  function seatCompare(a, b) {
    return a.seats[0].localeCompare(b.seats[0], "ja", { numeric: true });
  }

  /* ---------------------- データを表示用に整える ---------------------- */
  function prepare(rows) {
    var merged = [], byKey = {};
    rows.forEach(function (row) {
      if (!row) return;
      var name = tidy(row.exhibitorName);
      if (!name) return;
      var ex = {
        id: Number(row.id) || 0,
        name: name,
        pr: tidy(row.shortPR),
        menu: tidy(row.menuName),
        intro: tidy(row.selfIntro),
        genres: splitGenres(row.specialtyGenres),
        category: tidy(row.category),
        reserve: tidy(row.advanceReservation),
        links: cleanLinks(row.snsLinks),
        photo: cleanPhoto(row.photo),
        seats: tidy(row.seatNumber) ? [tidy(row.seatNumber)] : []
      };
      // 2ブース分などで、同じ内容の申込が2件あるときは1件にまとめる（席番号は両方出す）。
      var key = JSON.stringify([ex.name, ex.pr, ex.menu, ex.intro, ex.genres, ex.reserve, ex.category]);
      var same = byKey[key];
      if (same) {
        ex.seats.forEach(function (s) { if (same.seats.indexOf(s) === -1) same.seats.push(s); });
        if (!same.photo) same.photo = ex.photo;
        ex.links.forEach(function (l) {
          if (!same.links.some(function (x) { return x.href === l.href; })) same.links.push(l);
        });
        return;
      }
      byKey[key] = ex;
      merged.push(ex);
    });

    merged.forEach(function (ex) {
      ex.canReserve = ex.reserve === "可";
      ex.hay = norm([ex.name, ex.pr, ex.menu, ex.intro, ex.genres.join(" "), ex.category, ex.seats.join(" ")].join("\n"));
    });

    merged.sort(function (a, b) { return a.id - b.id; });
    var seated = merged.filter(function (ex) { return ex.seats.length; }).sort(seatCompare);
    var rest = shuffled(merged.filter(function (ex) { return !ex.seats.length; }), dailySeed());
    return seated.concat(rest);
  }

  /* ---------------------- 1件を作る ----------------------
     写真・名前・一言PR・メニュー・リンクは、押さなくても見える。
     長くなる自己紹介だけ、押して開く。 */
  function block(label, text) {
    var div = el("div", "ex-block");
    div.appendChild(el("h3", "ex-label", label));
    div.appendChild(el("p", "ex-user", text));
    return div;
  }

  function build(ex) {
    var art = el("article", "ex");

    // 一番上の段：席番号の札（会場図の番号と同じもの）と、出展カテゴリ。
    if (ex.seats.length || ex.category) {
      var top = el("div", "ex-top");
      if (ex.seats.length) {
        var no = el("p", "ex-no");
        no.appendChild(el("small", "", "No."));
        no.appendChild(document.createTextNode(ex.seats.join("・")));
        top.appendChild(no);
      }
      if (ex.category) top.appendChild(el("p", "ex-cat", ex.category));
      art.appendChild(top);
    }

    var head = el("div", "ex-head");
    if (ex.photo) {
      // 枠の大きさは先に決めてある（festa.css）。写真はその中に、もとの縦横比のまま収める。
      var frame = el("div", "ex-photo");
      var img = el("img");
      img.alt = "";              // 名前はすぐ横に書いてある
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener("load", function () { img.className = "is-in"; });
      // 読み込めなかった写真は、枠ごと外す（「画像なし」の絵は出さない）。
      img.addEventListener("error", function () { if (frame.parentNode) frame.parentNode.removeChild(frame); });
      img.src = ex.photo;
      frame.appendChild(img);
      head.appendChild(frame);
    }
    var text = el("div", "ex-head-text");
    var tags = el("p", "ex-tags");
    if (ex.canReserve) tags.appendChild(el("span", "tag tag-aka", "事前予約できます"));
    else if (ex.reserve === "不可") tags.appendChild(el("span", "tag tag-line", "当日受付のみ"));
    if (tags.firstChild) text.appendChild(tags);
    text.appendChild(el("h2", "ex-name", ex.name));
    if (ex.pr) text.appendChild(el("p", "ex-pr", ex.pr));
    head.appendChild(text);
    art.appendChild(head);

    if (ex.menu) art.appendChild(block("メニュー", ex.menu));

    if (ex.links.length) {
      if (ex.canReserve) art.appendChild(el("p", "ex-note", "事前予約は、下のリンクから出展者へ直接お問い合わせください。"));
      var ul = el("ul", "ex-links");
      ex.links.forEach(function (link) {
        var li = el("li");
        var a = el("a", "", link.label);
        a.href = link.href;
        a.target = "_blank";
        a.rel = "noopener nofollow ugc";
        a.setAttribute("data-out", link.name);
        li.appendChild(a);
        ul.appendChild(li);
      });
      art.appendChild(ul);
    }

    if (ex.intro || ex.genres.length) {
      var more = el("details", "ex-more");
      more.appendChild(el("summary", "", ex.intro ? "自己紹介を読む" : "相談できることを見る"));
      if (ex.intro) more.appendChild(el("p", "ex-user", ex.intro));
      if (ex.genres.length) {
        var g = el("p", "ex-genres");
        g.appendChild(el("b", "", "相談できること"));
        g.appendChild(document.createTextNode(ex.genres.join("／")));
        more.appendChild(g);
      }
      art.appendChild(more);
    }
    return art;
  }

  /* 名前の一覧の1行。押すと、その出展者（anchor）へ飛ぶ。席番号があれば、番号を先に出す。 */
  function tocItem(ex, anchor) {
    var li = el("li");
    var a = el("a");
    a.href = "#" + anchor;
    if (ex.seats.length) a.appendChild(el("span", "ex-toc-no", ex.seats.join("・")));
    a.appendChild(el("span", "ex-toc-name", ex.name));
    li.appendChild(a);
    return li;
  }

  /* ---------------------- 絞り込み ---------------------- */
  function apply() {
    var words = norm(q.value).split(/[\s\u3000]+/).filter(Boolean);
    var onlyReserve = reserve.checked, shown = 0;
    items.forEach(function (it) {
      var ok = (!pickedCat || it.ex.category === pickedCat)
        && (!pickedGenres.length || pickedGenres.some(function (g) { return it.ex.genres.indexOf(g) !== -1; }))
        && (!onlyReserve || it.ex.canReserve)
        && words.every(function (w) { return it.ex.hay.indexOf(w) !== -1; });
      it.node.hidden = !ok;
      it.toc.hidden = !ok;
      if (ok) shown++;
    });
    var filtered = words.length > 0 || !!pickedCat || pickedGenres.length > 0 || onlyReserve;
    count.textContent = filtered ? items.length + "件中 " + shown + "件" : items.length + "の出展者";
    clear.hidden = !filtered;
    empty.hidden = shown > 0;
    list.hidden = shown === 0;
    // 名前の一覧も、いま出ている出展者だけにする。
    toc.hidden = shown === 0;
    tocCount.textContent = "（" + shown + "件）";
    placeBack();
  }

  /* 押して選ぶボタン。選んでいるものは aria-pressed="true"（見た目も festa.css がこれで変える）。 */
  function chip(label, value) {
    var b = el("button", "chip", label);
    b.type = "button";
    b.setAttribute("data-value", value);
    b.setAttribute("aria-pressed", "false");
    return b;
  }
  function paintChips() {
    Array.prototype.forEach.call(cats.children, function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-value") === pickedCat));
    });
    Array.prototype.forEach.call(genres.children, function (b) {
      var v = b.getAttribute("data-value");
      // 「すべて」は、何も選んでいないときに選ばれた見た目にする。
      b.setAttribute("aria-pressed", String(v ? pickedGenres.indexOf(v) !== -1 : !pickedGenres.length));
    });
  }
  // 並び順の決まっている言葉を先に、ほかにデータにあった言葉をその後ろに。
  function ordered(order, counts) {
    return order.filter(function (v) { return counts[v]; })
      .concat(Object.keys(counts).filter(function (v) { return order.indexOf(v) === -1; }));
  }

  function clearFilter() {
    q.value = "";
    pickedCat = "";
    pickedGenres = [];
    reserve.checked = false;
    paintChips();
    apply();
  }

  /* ---------------------- 画面の切り替え ---------------------- */
  function showState(title, text, button) {
    state.className = "ex-state";
    state.textContent = "";
    state.appendChild(el("b", "", title));
    state.appendChild(document.createTextNode(text));
    if (button) state.appendChild(button);
    state.hidden = false;
    page.hidden = true;
  }

  function showClosed() {
    var a = el("a", "btn btn-sub", "トップページへ");
    a.href = document.querySelector(".site-home").getAttribute("href");
    showState("出展者紹介は準備中です", "出展者がそろいましたら、このページに載せます。", a);
  }

  function showError() {
    var b = el("button", "btn btn-sub", "もう一度読み込む");
    b.type = "button";
    b.addEventListener("click", load);
    showState("一覧を読み込めませんでした", "時間をおいて、もう一度お試しください。", b);
  }

  function showLoading() {
    state.className = "ex-state is-loading";
    state.textContent = "出展者の一覧を読み込んでいます…";
    state.hidden = false;
    page.hidden = true;
  }

  // 取得元が不調のときは、控えてあった内容が返る。いつの内容かを断っておく。
  function showStale(result) {
    var t = result.stale ? Date.parse(result.generatedAt || "") : NaN;
    if (isNaN(t)) { stale.hidden = true; return; }
    var d = new Date(t + 9 * 60 * 60 * 1000);
    var mm = d.getUTCMinutes();
    stale.textContent = (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日 "
      + d.getUTCHours() + ":" + (mm < 10 ? "0" : "") + mm + " 時点の内容です。";
    stale.hidden = false;
  }

  function showList(result) {
    var rows = prepare(result.exhibitors);
    if (!rows.length) { showClosed(); return; }

    // 押して選ぶボタン。データにある言葉だけを出す。
    var catCounts = {}, genreCounts = {};
    rows.forEach(function (ex) {
      if (ex.category) catCounts[ex.category] = (catCounts[ex.category] || 0) + 1;
      ex.genres.forEach(function (g) { genreCounts[g] = (genreCounts[g] || 0) + 1; });
    });
    var catNames = ordered(CATEGORY_ORDER, catCounts);
    var genreNames = ordered(GENRE_ORDER, genreCounts);
    if (catNames.indexOf(pickedCat) === -1) pickedCat = "";
    pickedGenres = pickedGenres.filter(function (g) { return genreNames.indexOf(g) !== -1; });

    // 出展カテゴリは1つ選ぶ。2種類以上あるときだけ出す
    // （GASが古いあいだは出展カテゴリが届かないので、そのときも出さない）。
    cats.textContent = "";
    if (catNames.length > 1) {
      cats.appendChild(chip("すべて", ""));
      catNames.forEach(function (c) { cats.appendChild(chip(c, c)); });
    }
    $("catGroup").hidden = catNames.length < 2;

    // 相談したいことは、いくつでも選べる。「すべて」を押すと、選んだものを全部外す。
    genres.textContent = "";
    if (genreNames.length) genres.appendChild(chip("すべて", ""));
    genreNames.forEach(function (g) { genres.appendChild(chip(g, g)); });
    $("genreGroup").hidden = genreNames.length === 0;
    paintChips();

    // 席番号が入ったら、番号でも探せることを入力欄に書く。
    var hint = rows.some(function (ex) { return ex.seats.length; })
      ? "出展名・メニュー・番号で探す" : "出展名・メニューで探す";
    q.placeholder = hint;
    q.setAttribute("aria-label", hint);

    var frag = document.createDocumentFragment(), tocFrag = document.createDocumentFragment(), used = {};
    items = rows.map(function (ex, i) {
      var node = build(ex);
      // 名前の一覧から飛ぶ先の名前。申込の番号から作る（番号がない・重なるときは並び順から）。
      var anchor = ex.id > 0 && !used[ex.id] ? "e" + ex.id : "x" + i;
      used[ex.id] = true;
      node.id = anchor;
      var line = tocItem(ex, anchor);
      frag.appendChild(node);
      tocFrag.appendChild(line);
      return { ex: ex, node: node, toc: line };
    });
    list.textContent = "";
    list.appendChild(frag);
    tocList.textContent = "";
    tocList.appendChild(tocFrag);

    showStale(result);
    showMap();
    state.hidden = true;
    page.hidden = false;
    apply();

    // 「…#e12」のように、1件を指したURLで開いたときは、その出展者へ飛ぶ。
    if (/^#[ex][0-9]+$/.test(location.hash)) {
      var target = document.getElementById(location.hash.slice(1));
      if (target && !target.hidden) {
        location.replace(location.hash);   // 一覧ができたあとで、もう一度その場所へ（マーカーも付く）
        target.scrollIntoView();
      }
    }
  }

  /* ---------------------- 会場図 ----------------------
     押して開いたときに、はじめて画像を読み込む（見ない人の通信量を増やさない）。
     画像を押すと、画像だけを別の画面で開く（指で拡大して見られる）。 */
  var mapReady = false;
  function showMap() {
    var box = $("map");
    // このサイトの中の画像だけ（"/" 1つで始まる場所。"//" で始まるものは、よそのサイトを指す）。
    var ok = /^\/(?!\/)[A-Za-z0-9_\-./]+\.(?:png|jpe?g|webp|svg)$/.test(MAP_IMAGE);
    box.hidden = !ok;
    if (!ok || mapReady) return;
    mapReady = true;
    $("mapLink").href = MAP_IMAGE;
    box.addEventListener("toggle", function () {
      if (!box.open) return;
      if (!$("mapImg").getAttribute("src")) $("mapImg").src = MAP_IMAGE;
      track("ExhibitorsMapOpen");
    });
  }

  /* ---------------------- 読み込み ---------------------- */
  function load() {
    if (!OPEN_ROUND && !PREVIEW) { showClosed(); return; }
    showLoading();

    // GASの返事が遅いことがある。30秒待って返らなければ、読み込めなかった案内に切り替える。
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 30000);

    fetch(API, ctrl ? { signal: ctrl.signal } : undefined)
      .then(function (res) { return res.json(); })
      .then(function (result) {
        clearTimeout(timer);
        if (!result || !result.success || !Array.isArray(result.exhibitors)) throw new Error("no data");
        // 開催回が切り替わっていたら、公開の合図があるまで出さない。
        if (!PREVIEW && String(result.eventName || "").trim() !== OPEN_ROUND) { showClosed(); return; }
        showList(result);
      })
      .catch(function () {
        clearTimeout(timer);
        showError();
      });
  }

  /* ---------------------- 操作 ---------------------- */
  var typing = null;
  q.addEventListener("input", function () {
    clearTimeout(typing);
    typing = setTimeout(function () { apply(); track("ExhibitorsFilter", { kind: "search" }); }, 150);
  });
  cats.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest(".chip") : null;
    if (!b) return;
    var v = b.getAttribute("data-value");
    pickedCat = v === pickedCat ? "" : v;   // 選んでいるものをもう一度押すと「すべて」に戻る
    paintChips();
    apply();
    track("ExhibitorsFilter", { kind: "category" });
  });
  genres.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest(".chip") : null;
    if (!b) return;
    var v = b.getAttribute("data-value"), at = pickedGenres.indexOf(v);
    if (!v) pickedGenres = [];               // 「すべて」
    else if (at === -1) pickedGenres.push(v);
    else pickedGenres.splice(at, 1);
    paintChips();
    apply();
    track("ExhibitorsFilter", { kind: "genre" });
  });
  reserve.addEventListener("change", function () { apply(); track("ExhibitorsFilter", { kind: "reserve" }); });
  $("filter").addEventListener("submit", function (e) {
    e.preventDefault();
    q.blur();  // スマホのキーボードを閉じて、一覧を見せる
  });
  clear.addEventListener("click", clearFilter);
  $("clear2").addEventListener("click", clearFilter);

  /* 1件ずつ中身を見せるので、一覧は長い。読み進めたあとに、戻るボタンを出す。
     - 名前の一覧を開いているときは「名前の一覧へ戻る」（名前を押して飛んだあと、次の名前を選べるように）。
     - 閉じているときは「探すへ戻る」。広い画面では「探す」が横に付いてくるので、こちらは出さない
       （出し分けは festa.css）。 */
  var back = $("back");
  function backTo() { return toc.open && !toc.hidden ? toc : $("filter"); }
  function placeBack() {
    var to = backTo(), toToc = to === toc;
    back.hidden = page.hidden || to.getBoundingClientRect().bottom > 0;
    back.textContent = toToc ? "名前の一覧へ戻る" : "探すへ戻る";
    back.className = toToc ? "ex-back is-toc" : "ex-back";
  }
  var waiting = false;
  window.addEventListener("scroll", function () {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(function () { waiting = false; placeBack(); });
  }, { passive: true });
  back.addEventListener("click", function () {
    backTo().scrollIntoView();
    back.hidden = true;
    track("ExhibitorsBackToFilter");
  });
  toc.addEventListener("toggle", function () {
    if (toc.open) track("ExhibitorsTocOpen");
    placeBack();
  });

  // ?q=… が付いていたら、その言葉で探した状態で開く（SNSなどから特定の出展者へ案内するとき用）。
  var preset = /[?&]q=([^&]*)/.exec(location.search);
  if (preset) {
    try { q.value = decodeURIComponent(preset[1].replace(/\+/g, " ")).slice(0, 60); } catch (e) { /* 読めない値は無視 */ }
  }

  /* ---------------------- 計測 ----------------------
     このページに来た人         = PageView
     探す機能を使った人         = ExhibitorsFilter（kind: search / category / genre / reserve）
     会場図を開いた人           = ExhibitorsMapOpen
     自己紹介を開いた人         = ExhibitorsIntroOpen
     名前の一覧を開いた人       = ExhibitorsTocOpen
     名前の一覧から飛んだ人     = ExhibitorsTocJump（出展名は送らない）
     戻るボタンを押した人       = ExhibitorsBackToFilter（探すへ戻る・名前の一覧へ戻る）
     出展者のリンクを押した人   = ExhibitorsOutbound（kind: Instagram など。出展名は送らない）
     診断へ進んだ人             = ExhibitorsDiagnosisClick（診断側の ShijinStart に entry=exhibitors が付く）
     フェスタのLINEへ進んだ人   = ExhibitorsLineClick ＋ 標準イベント Lead
     同じ種類は1回だけ数える。出展者自身のLINEへのリンクは Lead に数えない。 */
  var fired = {};
  function track(name, params) {
    var key = name + ":" + (params && (params.kind || params.pos) || "");
    if (fired[key]) return;
    fired[key] = true;
    if (typeof fbq !== "undefined") fbq("trackCustom", name, params || {});
    if (typeof gtag !== "undefined") gtag("event", name, params || {});
  }

  // details の開閉（toggle）は親へ伝わらないので、伝わる前の段階で受け取る。
  list.addEventListener("toggle", function (e) {
    if (e.target && e.target.open) track("ExhibitorsIntroOpen");
  }, true);

  document.addEventListener("click", function (e) {
    var a = e.target.closest ? e.target.closest("a") : null;
    if (!a) return;
    if (a.hasAttribute("data-out")) {
      track("ExhibitorsOutbound", { kind: a.getAttribute("data-out") });
      return;
    }
    if (tocList.contains(a)) { track("ExhibitorsTocJump"); return; }
    var kind = a.getAttribute("data-track");
    var pos = a.getAttribute("data-pos") || "";
    if (kind === "line") {
      if (!fired.Lead) {
        fired.Lead = true;
        if (typeof fbq !== "undefined") fbq("track", "Lead");
      }
      track("ExhibitorsLineClick", { pos: pos });
    } else if (kind === "diagnosis") {
      track("ExhibitorsDiagnosisClick", { pos: pos });
    }
  });

  load();
})();
