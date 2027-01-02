/* =====================================================================
   開催回・日時・会場を、管理画面の設定（/apply/config.json）から出す。

   ページに日付や階を直接書くと、次の開催で古い表示が残る。
   ここを通せば、管理画面で設定を変えるだけで全ページが切り替わる。

   使い方（HTML側）
     <span data-event="date"></span>      2027年2月23日（火・祝）
     <span data-event="time"></span>      10:30〜16:30
     <span data-event="monthDay"></span>  2月23日
     <span data-event="year"></span>      2027年
     <span data-event="md"></span>        2.23（大きく見せる日付）
     <span data-event="wd"></span>        火・祝（設定のかっこの中をそのまま。計算で曜日を足さない）
     <span data-event="wdLines"></span>   火と祝を1行ずつ（曜日の丸の中に縦に並べる用）
     <span data-event="round"></span>     第7回
     <span data-event="place"></span>     東京都立産業貿易センター 台東館4階
     <span data-event="title"></span>     第7回 ぶち癒しフェスタin東京

   <html> に付くクラス
     event-ready   設定を読めた
     event-failed  設定を読めなかった（日時の欄は出さず、LINEでの案内に切り替える）
     event-past    開催日を過ぎている（「終了しました」の案内に切り替える）
     event-plain-date  設定の日付が「2027年2月23日（火・祝）」の形で読めない
                       （大きな日付 .when-big は出さず、設定の文字のまま .when-plain に出す）

   JavaScript から使うときは window.buchiEvent（Promise）を待つ。
   上の項目のほかに、次のものが入っている。
     recruit   出展者募集の状況（下の recruitStatus を参照）
     startISO  開始の日時 "2027-02-23T10:30:00+09:00"（検索エンジン向けの情報に使う）
     endISO    終了の日時
     config    読んだ設定そのもの
   ===================================================================== */
(function () {
  var CONFIG_URL = "/apply/config.json";

  function toHalfWidth(s) {
    return s.replace(/[０-９]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });
  }

  // "2026-10-01 12:00:00"（日本時間）→ ミリ秒。空欄・読めない値は null（その側は制限なし）。
  function parseJst(text) {
    var m = String(text || "").trim()
      .match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
    if (!m) return null;
    var t = Date.parse(m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":" + (m[6] || "00") + "+09:00");
    return isNaN(t) ? null : t;
  }

  // 出展者募集の状況。申込フォーム（apply/script.js の getApplicationPeriod / isBoothFull）と同じ見方。
  //   before    受付開始前
  //   open      受付中
  //   waitlist  全ブース満枠・キャンセル待ち受付中
  //   full      全ブース満枠（キャンセル待ちなし）
  //   closed    受付終了、または開催日を過ぎた
  // ここで見るのは管理画面の「満枠」チェックだけ。定員に達したかどうかの数は Worker が持っている。
  function recruitStatus(cfg, isPast) {
    if (isPast) return "closed";
    var now = Date.now();
    var start = parseJst(cfg.applicationStart);
    var end = parseJst(cfg.applicationEnd);
    if (start !== null && now < start) return "before";
    if (end !== null && now > end) return "closed";
    var booths = Array.isArray(cfg.booths) ? cfg.booths : [];
    var allFull = booths.length > 0 && booths.every(function (b) { return b && b.soldOut; });
    if (!allFull) return "open";
    return cfg.waitlistEnabled !== false ? "waitlist" : "full";
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  // "2027年2月23日（火・祝）　10:30~16:30" のような設定値を、日付と時間に分ける。
  function parse(cfg) {
    var raw = toHalfWidth(String(cfg.eventDate || "")).replace(/[~～]/g, "〜").trim();
    var parts = raw.split(/[\s\u3000]+/);
    var date = parts[0] || "";
    var time = parts.slice(1).join(" ");
    var ymd = date.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    var paren = date.match(/[（(]([^）)]+)[）)]/);
    var round = String(cfg.eventName || "").trim();
    var place = toHalfWidth(String(cfg.eventLocation || "")).replace(/[\s\u3000]+/g, " ").trim();

    var isPast = false;
    if (ymd) {
      // 開催日の翌日0時（日本時間）を過ぎたら「終了」とみなす。
      var end = Date.UTC(+ymd[1], +ymd[2] - 1, +ymd[3] + 1) - 9 * 60 * 60 * 1000;
      isPast = Date.now() >= end;
    }

    // "10:30〜16:30" → 開始と終了の日時（日本時間）。読めないときは空欄。
    var hm = time.match(/(\d{1,2}):(\d{2})\D+(\d{1,2}):(\d{2})/);
    var day = ymd ? ymd[1] + "-" + pad2(+ymd[2]) + "-" + pad2(+ymd[3]) : "";
    var startISO = day && hm ? day + "T" + pad2(+hm[1]) + ":" + hm[2] + ":00+09:00" : "";
    var endISO = day && hm ? day + "T" + pad2(+hm[3]) + ":" + hm[4] + ":00+09:00" : "";

    return {
      round: round,
      date: date,
      time: time,
      monthDay: ymd ? (+ymd[2]) + "月" + (+ymd[3]) + "日" : "",
      year: ymd ? ymd[1] + "年" : "",
      md: ymd ? (+ymd[2]) + "." + (+ymd[3]) : "",
      wd: paren ? paren[1] : "",
      wdLines: paren ? paren[1].split("・").join("\n") : "",
      place: place,
      title: (round ? round + " " : "") + "ぶち癒しフェスタin東京",
      isPast: isPast,
      recruit: recruitStatus(cfg, isPast),
      startISO: startISO,
      endISO: endISO,
      config: cfg
    };
  }

  function fill(ev) {
    var nodes = document.querySelectorAll("[data-event]");
    for (var i = 0; i < nodes.length; i++) {
      var key = nodes[i].getAttribute("data-event");
      if (ev[key]) nodes[i].textContent = ev[key];
    }
    var root = document.documentElement;
    root.classList.add("event-ready");
    if (!ev.md) root.classList.add("event-plain-date");
    if (ev.isPast) root.classList.add("event-past");
  }

  function whenDomReady(fn) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", fn);
    } else {
      fn();
    }
  }

  window.buchiEvent = fetch(CONFIG_URL, { cache: "no-cache" })
    .then(function (res) {
      if (!res.ok) throw new Error("config " + res.status);
      return res.json();
    })
    .then(function (cfg) {
      var ev = parse(cfg);
      if (!ev.date) throw new Error("no eventDate");
      whenDomReady(function () { fill(ev); });
      return ev;
    })
    .catch(function () {
      whenDomReady(function () {
        document.documentElement.classList.add("event-failed");
      });
      return null;
    });
})();
