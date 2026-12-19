/* 用量与费用中心：普通用户看自己的，站长可切换全站、管理价格。 */
(function () {
  "use strict";
  var $ = function (s) { return document.querySelector(s); };
  var token = function () { try { return localStorage.getItem("mb_token") || ""; } catch (e) { return ""; } };
  var isAdmin = function () { try { return JSON.parse(localStorage.getItem("mb_user") || "{}").admin === true; } catch (e) { return false; } };
  var auth = function () { return { Authorization: "Bearer " + token(), "Content-Type": "application/json" }; };
  var money = function (v) { return "¥" + (Number(v) || 0).toFixed(6); };
  var num = function (v) { return (Number(v) || 0).toLocaleString("zh-CN"); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]; }); };

  var scope = "mine", days = 30, catalog = null;

  function params() {
    var p = new URLSearchParams({ scope: scope, days: days });
    var m = $("#f-model").value.trim(); if (m) p.set("model", m);
    var c = $("#f-channel").value.trim(); if (c) p.set("channel", c);
    var f = $("#f-feature").value; if (f) p.set("feature", f);
    var s = $("#f-status").value; if (s) p.set("status", s);
    return p;
  }

  function statCard(label, value, sub) {
    var d = document.createElement("div"); d.className = "uc-card";
    d.innerHTML = '<small>' + esc(label) + '</small><b>' + esc(value) + '</b>' + (sub ? '<span>' + esc(sub) + '</span>' : '');
    return d;
  }

  function renderRanking(rows, selector, emptyText) {
    var target = typeof selector === 'string' ? $(selector) : selector;
    if (!target) return;
    target.innerHTML = "";
    if (!rows || !rows.length) { target.innerHTML = '<p class="uc-empty">' + esc(emptyText) + '</p>'; return; }
    rows.slice(0, 10).forEach(function (r) {
      var d = document.createElement("div"); d.className = "uc-row";
      d.innerHTML = '<span class="uc-name" title="' + esc(r.name) + '">' + esc(r.name) + '</span>' +
        '<span class="uc-bar"><i style="width:' + Math.max(2, r.calls * 4) + '%"></i></span>' +
        '<span class="uc-num">' + num(r.calls) + ' 次 · ' + money(r.cny) + '</span>';
      target.appendChild(d);
    });
  }

  function renderTrend(trend) {
    var box = $("#uc-trend"); box.innerHTML = "";
    if (!trend || !trend.length) { box.innerHTML = '<p class="uc-empty">暂无趋势数据</p>'; return; }
    var max = Math.max.apply(null, trend.map(function (t) { return t.calls; })) || 1;
    trend.forEach(function (t) {
      var d = document.createElement("div"); d.className = "uc-day";
      d.title = t.day + "：" + t.calls + " 次 · " + money(t.cny);
      d.innerHTML = '<i style="height:' + Math.max(3, Math.round(t.calls / max * 100)) + '%"></i><small>' + esc(t.day.slice(5)) + '</small>';
      box.appendChild(d);
    });
  }

  function load() {
    var note = $("#uc-note"); note.textContent = "正在汇总…";
    fetch("/api/chat?stats=1&" + params(), { headers: { Authorization: "Bearer " + token() }, cache: "no-store" })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || "读取失败"); return d; }); })
      .then(function (d) {
        note.textContent = "已扫描 " + num(d.range.scanned) + " 条记录 · 近 " + d.range.days + " 天";
        var cards = $("#uc-cards"); cards.innerHTML = "";
        cards.appendChild(statCard("今日 Token", num(d.today.tokens), d.today.calls + " 次调用"));
        cards.appendChild(statCard("今日费用", money(d.today.cny), d.today.unknown + " 次未知价"));
        cards.appendChild(statCard("本月费用", money(d.month.cny), num(d.month.calls) + " 次调用"));
        cards.appendChild(statCard("调用次数", num(d.total.calls), "成功率 " + Math.round(d.successRate * 100) + "%"));
        cards.appendChild(statCard("平均耗时", d.avgMs + " ms", "未知价 " + d.total.unknown + " 次"));
        renderRanking(d.byModel, "#uc-models", "暂无模型数据");
        renderRanking(d.byChannel, "#uc-channels", "暂无渠道数据");
        renderRanking(d.byFeature, "#uc-features", "暂无功能数据");
        if (d.byUser) renderRanking(d.byUser, "#uc-users", "暂无用户数据"); else $("#uc-users").innerHTML = '<p class="uc-empty">仅站长可见</p>';
        renderTrend(d.trend);
        $("#uc-unpriced").textContent = d.unpricedModels.length ? "未计价模型：" + d.unpricedModels.join("、") : "全部模型已计价";
        window.__usageData = d;
      })
      .catch(function (e) { note.textContent = e.message || "读取失败，请检查登录"; });
  }

  function csvCell(v) {
    var s = String(v == null ? "" : v);
    // 防公式注入：任何以 = + - @ 或空白开头的单元格前置单引号
    if (/^[\s=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }
  function exportCsv() {
    var d = window.__usageData;
    if (!d) return;
    fetch("/api/chat?usage=1&scope=" + scope + "&limit=1000", { headers: { Authorization: "Bearer " + token() } })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        var head = ["时间", "账号", "渠道", "模型", "功能", "输入", "输出", "Token", "费用(CNY)", "状态", "请求ID"];
        var lines = [head.map(csvCell).join(",")];
        (data.items || []).forEach(function (v) {
          lines.push([v.created_at || v.at, v.username || v.account, v.source || v.channel,
            v.actual_model || v.model, v.feature || "chat", v.input_tokens, v.output_tokens,
            v.total_tokens, v.cost_cny, v.status, v.request_id].map(csvCell).join(","));
        });
        var blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
        var a = document.createElement("a"); a.href = URL.createObjectURL(blob);
        a.download = "qwwq-usage.csv"; a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 30000);
      });
  }

  function loadPrices() {
    if (!isAdmin()) { $("#uc-admin").hidden = true; return; }
    $("#uc-admin").hidden = false;
    fetch("/api/chat?prices=1", { headers: { Authorization: "Bearer " + token() } })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || "读取失败"); return d; }); })
      .then(function (d) {
        catalog = d;
        $("#uc-fx").textContent = "汇率 USD→CNY：" + d.fx + "（可在服务端 AI_USD_CNY 调整）";
        var sel = $("#p-builtin"); sel.innerHTML = '<option value="">选择内置模型…</option>';
        Object.keys(d.builtin).sort().forEach(function (k) {
          var o = document.createElement("option"); o.value = k;
          o.textContent = k + " · $" + d.builtin[k].input + "/$" + d.builtin[k].output;
          sel.appendChild(o);
        });
        renderOverrides(d.overrides);
      })
      .catch(function (e) { $("#uc-fx").textContent = e.message || "价格读取失败"; });
  }

  function renderOverrides(overrides) {
    var box = $("#p-list"); box.innerHTML = "";
    var keys = Object.keys(overrides || {});
    if (!keys.length) { box.innerHTML = '<p class="uc-empty">暂无站长自定义规则，当前按内置目录/环境变量计价。</p>'; return; }
    keys.forEach(function (k) {
      var r = overrides[k];
      var d = document.createElement("div"); d.className = "uc-row";
      d.innerHTML = '<span class="uc-name">' + esc(k) + '</span><span class="uc-num">' +
        (r.currency || "CNY") + " 入 " + r.input + " / 出 " + r.output + (r.disabled ? " · 已停用" : "") + '</span>' +
        '<button type="button" data-del="' + esc(k) + '">删除</button>';
      box.appendChild(d);
    });
    box.querySelectorAll("button[data-del]").forEach(function (b) {
      b.onclick = function () {
        var parts = b.getAttribute("data-del").split(":");
        var model = parts.pop(), channel = parts.join(":");
        savePrice({ op: "delete", channel: channel, model: model });
      };
    });
  }

  function savePrice(body) {
    fetch("/api/chat?prices=1", { method: "POST", headers: auth(), body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.error || "保存失败"); return d; }); })
      .then(function () { $("#p-msg").textContent = "已保存"; loadPrices(); })
      .catch(function (e) { $("#p-msg").textContent = e.message || "保存失败"; });
  }

  function bind() {
    $("#f-apply").onclick = load;
    $("#uc-scope").onchange = function () { scope = this.value; load(); };
    $("#uc-days").onchange = function () { days = Number(this.value) || 30; load(); };
    $("#uc-export").onclick = exportCsv;
    $("#p-apply").onclick = function () {
      var builtin = $("#p-builtin").value;
      var model = $("#p-model").value.trim() || builtin;
      var channel = $("#p-channel").value.trim() || "default";
      var rule = builtin && catalog ? catalog.builtin[builtin] : null;
      savePrice({ channel: channel, model: model, rule: {
        input: Number($("#p-input").value) || (rule && rule.input),
        output: Number($("#p-output").value) || (rule && rule.output),
        cached: $("#p-cached").value === "" ? (rule && rule.cached) : Number($("#p-cached").value),
        currency: $("#p-currency").value,
        vendor: rule && rule.vendor
      } });
    };
    $("#p-builtin").onchange = function () {
      if (!catalog || !this.value) return;
      var r = catalog.builtin[this.value];
      $("#p-input").value = r.input; $("#p-output").value = r.output;
      $("#p-cached").value = r.cached == null ? "" : r.cached;
      $("#p-currency").value = r.currency || "USD";
      if (!$("#p-model").value.trim()) $("#p-model").value = this.value;
    };
  }

  window.UsageCenter = { init: function () { bind(); load(); loadPrices(); }, money: money, csvCell: csvCell };
})();
