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

  /* 写真を読んでよい置き場所（Workerが公開用の写しを置くR2。worker/wrangler.toml の R2_PUBLIC_URL）。
     ここにないURLが届いても、写真として出さない。置き場所を替えたら、ここも替える。 */
  var PHOTO_HOSTS = ["pub-66037ae487194387bd8941466131ce7c.r2.dev"];

  function $(id) { return document.getElementById(id); }
  var page = $("page"), list = $("list"), state = $("state"), empty = $("empty");
  var q = $("q"), genre = $("genre"), reserve = $("reserve");
  var count = $("count"), clear = $("clear"), stale = $("stale");
  var items = [];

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
  // 公開用の写真のURL。https で、決めた置き場所のものだけを通す。
  function cleanPhoto(raw) {
    var s = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!s) return "";
    var url;
    try { url = new URL(s); } catch (e) { return ""; }
    if (url.protocol !== "https:" || url.username || url.password) return "";
    if (PHOTO_HOSTS.indexOf(url.hostname.toLowerCase()) === -1) return "";
    return url.href;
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
        reserve: tidy(row.advanceReservation),
        links: cleanLinks(row.snsLinks),
        photo: cleanPhoto(row.photo),
        seats: tidy(row.seatNumber) ? [tidy(row.seatNumber)] : []
      };
      // 2ブース分などで、同じ内容の申込が2件あるときは1件にまとめる（席番号は両方出す）。
      var key = JSON.stringify([ex.name, ex.pr, ex.menu, ex.intro, ex.genres, ex.reserve]);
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
      ex.hay = norm([ex.name, ex.pr, ex.menu, ex.intro, ex.genres.join(" "), ex.seats.join(" ")].join("\n"));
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

    var head = el("div", "ex-head");
    if (ex.photo) {
      var img = el("img", "ex-photo");
      img.alt = "";              // 名前はすぐ横に書いてある
      img.width = 320;
      img.height = 320;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      // 読み込めなかった写真は、枠ごと外す（「画像なし」の絵は出さない）。
      img.addEventListener("error", function () { if (img.parentNode) img.parentNode.removeChild(img); });
      img.src = ex.photo;
      head.appendChild(img);
    }
    var text = el("div", "ex-head-text");
    var tags = el("p", "ex-tags");
    if (ex.seats.length) tags.appendChild(el("span", "tag", "席 " + ex.seats.join("・")));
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

  /* ---------------------- 絞り込み ---------------------- */
  function apply() {
    var words = norm(q.value).split(/[\s\u3000]+/).filter(Boolean);
    var g = genre.value, onlyReserve = reserve.checked, shown = 0;
    items.forEach(function (it) {
      var ok = (!g || it.ex.genres.indexOf(g) !== -1)
        && (!onlyReserve || it.ex.canReserve)
        && words.every(function (w) { return it.ex.hay.indexOf(w) !== -1; });
      it.node.hidden = !ok;
      if (ok) shown++;
    });
    var filtered = words.length > 0 || !!g || onlyReserve;
    count.textContent = filtered ? items.length + "件中 " + shown + "件" : items.length + "の出展者";
    clear.hidden = !filtered;
    empty.hidden = shown > 0;
    list.hidden = shown === 0;
  }

  function clearFilter() {
    q.value = "";
    genre.value = "";
    reserve.checked = false;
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

    // 相談したいことの選択肢（件数つき）。
    var counts = {};
    rows.forEach(function (ex) {
      ex.genres.forEach(function (g) { counts[g] = (counts[g] || 0) + 1; });
    });
    var names = GENRE_ORDER.filter(function (g) { return counts[g]; })
      .concat(Object.keys(counts).filter(function (g) { return GENRE_ORDER.indexOf(g) === -1; }));
    while (genre.options.length > 1) genre.remove(1);
    names.forEach(function (g) {
      var o = el("option", "", g + "（" + counts[g] + "）");
      o.value = g;
      genre.appendChild(o);
    });

    var frag = document.createDocumentFragment();
    items = rows.map(function (ex) {
      var node = build(ex);
      frag.appendChild(node);
      return { ex: ex, node: node };
    });
    list.textContent = "";
    list.appendChild(frag);

    showStale(result);
    state.hidden = true;
    page.hidden = false;
    apply();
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
  genre.addEventListener("change", function () { apply(); track("ExhibitorsFilter", { kind: "genre" }); });
  reserve.addEventListener("change", function () { apply(); track("ExhibitorsFilter", { kind: "reserve" }); });
  $("filter").addEventListener("submit", function (e) {
    e.preventDefault();
    q.blur();  // スマホのキーボードを閉じて、一覧を見せる
  });
  clear.addEventListener("click", clearFilter);
  $("clear2").addEventListener("click", clearFilter);

  /* 1件ずつ中身を見せるので、一覧は長い。スマホでは、読み進めたあとに「探す」へ戻るボタンを出す
     （広い画面では「探す」が横に付いてくるので出さない。出し分けは festa.css）。 */
  var back = $("back");
  function placeBack() { back.hidden = page.hidden || $("filter").getBoundingClientRect().bottom > 0; }
  var waiting = false;
  window.addEventListener("scroll", function () {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(function () { waiting = false; placeBack(); });
  }, { passive: true });
  back.addEventListener("click", function () {
    $("filter").scrollIntoView();
    back.hidden = true;
    track("ExhibitorsBackToFilter");
  });

  // ?q=… が付いていたら、その言葉で探した状態で開く（SNSなどから特定の出展者へ案内するとき用）。
  var preset = /[?&]q=([^&]*)/.exec(location.search);
  if (preset) {
    try { q.value = decodeURIComponent(preset[1].replace(/\+/g, " ")).slice(0, 60); } catch (e) { /* 読めない値は無視 */ }
  }

  /* ---------------------- 計測 ----------------------
     このページに来た人         = PageView
     探す機能を使った人         = ExhibitorsFilter（kind: search / genre / reserve）
     自己紹介を開いた人         = ExhibitorsIntroOpen
     「探すへ戻る」を押した人   = ExhibitorsBackToFilter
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
