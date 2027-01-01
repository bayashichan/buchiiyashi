/* =====================================================================
   開催回・日時・会場を、管理画面の設定（/apply/config.json）から出す。

   ページに日付や階を直接書くと、次の開催で古い表示が残る。
   ここを通せば、管理画面で設定を変えるだけで全ページが切り替わる。

   使い方（HTML側）
     <span data-event="date"></span>      2027年2月23日（火・祝）
     <span data-event="time"></span>      10:30〜16:30
     <span data-event="monthDay"></span>  2月23日
     <span data-event="round"></span>     第7回
     <span data-event="place"></span>     東京都立産業貿易センター 台東館4階
     <span data-event="title"></span>     第7回 ぶち癒しフェスタin東京

   <html> に付くクラス
     event-ready   設定を読めた
     event-failed  設定を読めなかった（日時の欄は出さず、LINEでの案内に切り替える）
     event-past    開催日を過ぎている（「終了しました」の案内に切り替える）

   JavaScript から使うときは window.buchiEvent（Promise）を待つ。
   ===================================================================== */
(function () {
  var CONFIG_URL = "/apply/config.json";

  function toHalfWidth(s) {
    return s.replace(/[０-９]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    });
  }

  // "2027年2月23日（火・祝）　10:30~16:30" のような設定値を、日付と時間に分ける。
  function parse(cfg) {
    var raw = toHalfWidth(String(cfg.eventDate || "")).replace(/[~～]/g, "〜").trim();
    var parts = raw.split(/[\s\u3000]+/);
    var date = parts[0] || "";
    var time = parts.slice(1).join(" ");
    var ymd = date.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
    var round = String(cfg.eventName || "").trim();
    var place = toHalfWidth(String(cfg.eventLocation || "")).replace(/[\s\u3000]+/g, " ").trim();

    var isPast = false;
    if (ymd) {
      // 開催日の翌日0時（日本時間）を過ぎたら「終了」とみなす。
      var end = Date.UTC(+ymd[1], +ymd[2] - 1, +ymd[3] + 1) - 9 * 60 * 60 * 1000;
      isPast = Date.now() >= end;
    }

    return {
      round: round,
      date: date,
      time: time,
      monthDay: ymd ? (+ymd[2]) + "月" + (+ymd[3]) + "日" : "",
      place: place,
      title: (round ? round + " " : "") + "ぶち癒しフェスタin東京",
      isPast: isPast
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
