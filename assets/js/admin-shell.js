/* ══════════════════════════════════════════════════════════════
   ZFSN 创作工作台 · 后台外壳增强
   - 将原有扁平标签重组为分组侧栏
   - 顶栏增加运行状态、全局搜索、刷新入口
   - 不接管、不重写任何后台业务逻辑
   ══════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var ICONS = {
    overview: '<rect x="3.5" y="3.5" width="6.2" height="6.2" rx="1.2"/><rect x="14.3" y="3.5" width="6.2" height="6.2" rx="1.2"/><rect x="3.5" y="14.3" width="6.2" height="6.2" rx="1.2"/><rect x="14.3" y="14.3" width="6.2" height="6.2" rx="1.2"/>',
    msg: '<path d="M4.2 5.2h15.6v10.3H9.1L4.2 19z"/><path d="M8 9h8M8 12.1h5.4"/>',
    work: '<rect x="3.6" y="4.3" width="16.8" height="15.4" rx="2.2"/><path d="m5.2 16 4.1-4.1 3.1 3.1 2.4-2.4 4.2 4.2"/><circle cx="9" cy="8.6" r="1.4"/>',
    about: '<circle cx="12" cy="8" r="3.3"/><path d="M5 20c.7-3.4 3.1-5.3 7-5.3s6.3 1.9 7 5.3"/>',
    appearance: '<path d="M12 3.6a8.4 8.4 0 1 0 0 16.8c1.1 0 1.6-.7 1.3-1.6-.5-1.4.4-2.5 1.9-2.5h1.2a4 4 0 0 0 4-4c0-4.8-3.8-8.7-8.4-8.7Z"/><circle cx="8" cy="9" r=".8"/><circle cx="12" cy="7" r=".8"/><circle cx="15.7" cy="9.2" r=".8"/>',
    ai: '<path d="m12 3 1.5 4.5L18 9l-4.5 1.5L12 15l-1.5-4.5L6 9l4.5-1.5z"/><path d="m18.2 14 .8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
    aichat: '<path d="M4 5.6h11.8v8.2H9.2L4 17.2z"/><path d="M15.8 8.5H20v7.1l-3.2-2.2h-5.1"/>',
    inter: '<path d="M12 20s-7.3-4.4-7.3-9.4A4.2 4.2 0 0 1 12 7.5a4.2 4.2 0 0 1 7.3 3.1C19.3 15.6 12 20 12 20Z"/>',
    rhythm: '<path d="M9 18.2V6.5l9-2v10.2"/><circle cx="6.6" cy="18.2" r="2.4"/><circle cx="15.6" cy="16.7" r="2.4"/>',
    net: '<path d="M3.5 12h3l2-5 3.5 10 2.5-6 1.5 3h4.5"/>',
    sec: '<path d="M12 3.5 19 6v5.4c0 4.2-2.9 7.6-7 9.1-4.1-1.5-7-4.9-7-9.1V6z"/><path d="m9 12 2.1 2.1L15.2 10"/>',
    voice: '<rect x="8.6" y="3.2" width="6.8" height="11.2" rx="3.4"/><path d="M5.8 11.6a6.2 6.2 0 0 0 12.4 0M12 17.8v3.2M8.8 21h6.4"/>'
  };

  var GROUPS = [
    { key: "workspace", label: "工作空间", en: "WORKSPACE", tabs: ["overview", "msg", "work", "about"] },
    { key: "ai", label: "AI 工作室", en: "AI STUDIO", tabs: ["ai", "aichat", "inter", "rhythm"] },
    { key: "system", label: "系统", en: "SYSTEM", tabs: ["appearance", "sec"] },
    { key: "ops", label: "运维与日志", en: "DEVOPS", tabs: ["net", "voice"] }
  ];

  var SEARCH_EXTRA = [
    { tab: "voice", target: "#zfv-invite-list", label: "邀请码管理", hint: "ZF语音" },
    { tab: "voice", target: "#zfv-user-list", label: "用户目录与封禁", hint: "ZF语音" },
    { tab: "voice", target: "#zfv-settings-form", label: "注册 / 人机验证设置", hint: "ZF语音" },
    { tab: "voice", target: "#zfv-audit", label: "审计日志", hint: "ZF语音" },
    { tab: "voice", target: "#zfv-channel-list", label: "频道管理与音质", hint: "ZF语音" },
    { tab: "voice", target: "#zfv-channel-form", label: "新建频道", hint: "ZF语音" },
    { tab: "voice", target: "#zfv-server-form", label: "自建 SFU 服务器", hint: "ZF语音" },
    { tab: "appearance", label: "站点外观与主题", hint: "系统" },
    { tab: "sec", label: "管理员安全设置", hint: "系统" },
    { tab: "net", label: "服务自检", hint: "运维" }
  ];

  var searchIndex = [];
  var searchActive = -1;

  function $(sel, root) {
    return (root || document).querySelector(sel);
  }

  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function svg(name) {
    return '<svg class="nav-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || ICONS.overview) + "</svg>";
  }

  /* ── 顶栏 ───────────────────────────────────────────────── */
  function buildTopbar() {
    var top = $("#app > .top");
    if (!top || top.dataset.studioShell === "1") return;

    top.dataset.studioShell = "1";

    var tag = $(".tag", top);
    var status = document.createElement("span");
    status.className = "studio-status";
    status.id = "studio-status";
    status.innerHTML = "<i></i><span>Cloudflare Worker 直连</span><b>运行中</b>";
    if (tag && tag.nextSibling) top.insertBefore(status, tag.nextSibling);
    else top.appendChild(status);

    var search = document.createElement("div");
    search.className = "studio-search";
    search.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.8" cy="10.8" r="6.1"/><path d="m15.3 15.3 4.2 4.2"/></svg>' +
      '<input id="studio-search" type="search" placeholder="搜索设置、用户、频道…" autocomplete="off" aria-label="搜索后台功能" aria-controls="studio-search-panel" aria-expanded="false">' +
      '<kbd>⌘K</kbd>' +
      '<div class="studio-search-panel" id="studio-search-panel" hidden aria-live="polite"></div>';

    var me = $("#sessinfo", top);
    if (me) top.insertBefore(search, me);
    else top.appendChild(search);

    var refresh = document.createElement("button");
    refresh.type = "button";
    refresh.className = "tb icon";
    refresh.id = "studio-refresh";
    refresh.title = "刷新当前模块";
    refresh.setAttribute("aria-label", "刷新当前模块");
    refresh.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6.8v5.1h-5.1"/><path d="M19.2 11.8a7.4 7.4 0 1 0 .2 3.4"/></svg>';
    if (me) top.insertBefore(refresh, me);
    else top.appendChild(refresh);

    if (me && !me.textContent.trim()) me.textContent = "Admin";

    refresh.addEventListener("click", function () {
      var voicePane = $("#pane-voice");
      if (voicePane && voicePane.classList.contains("on")) {
        var voiceRefresh = $("#zfv-refresh");
        if (voiceRefresh) {
          voiceRefresh.click();
          return;
        }
      }
      var active = $(".tabs button.on");
      if (active) active.click();
    });

    fetchHealth(status);
    bindSearch(search);
  }

  function fetchHealth(status) {
    if (!status) return;
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname)) return;
    fetch("/api/health", { cache: "no-store", credentials: "same-origin" })
      .then(function (res) {
        if (!res.ok) throw new Error("http " + res.status);
        return res.json().catch(function () { return {}; });
      })
      .then(function () {
        status.classList.remove("offline");
        status.querySelector("b").textContent = "运行中";
      })
      .catch(function () {
        status.classList.add("offline");
        status.querySelector("b").textContent = "离线";
      });
  }

  /* ── 侧栏分组 ───────────────────────────────────────────── */
  function groupTabs() {
    var tabs = $("#app .tabs");
    if (!tabs || tabs.dataset.studioGrouped === "1") return;

    var buttons = {};
    $$(".tabs > button[data-tab]").forEach(function (btn) {
      buttons[btn.dataset.tab] = btn;
    });

    GROUPS.forEach(function (def) {
      var group = document.createElement("div");
      group.className = "nav-group";
      group.dataset.navGroup = def.key;

      var cap = document.createElement("div");
      cap.className = "nav-cap";
      cap.innerHTML = def.label + " <span>" + def.en + "</span>";
      group.appendChild(cap);

      def.tabs.forEach(function (key) {
        if (buttons[key]) group.appendChild(buttons[key]);
      });
      tabs.appendChild(group);
    });

    var foot = document.createElement("div");
    foot.className = "nav-foot";
    foot.innerHTML = "ZFSN / CREATOR CONSOLE<span>ADMIN ONLY · v2</span>";
    tabs.appendChild(foot);
    tabs.dataset.studioGrouped = "1";
  }

  function decorateTabs() {
    $$(".tabs button[data-tab]").forEach(function (btn) {
      if (btn.dataset.studioIcon === "1") return;
      btn.insertAdjacentHTML("afterbegin", svg(btn.dataset.tab));
      btn.dataset.studioIcon = "1";
    });
  }

  /* ── 全局搜索 ───────────────────────────────────────────── */
  function buildSearchIndex() {
    searchIndex = [];
    var seen = {};
    $$(".tabs button[data-tab]").forEach(function (btn) {
      var label = btn.textContent.replace(/\s+/g, " ").trim();
      if (!label) return;
      var key = btn.dataset.tab + ":" + label;
      if (seen[key]) return;
      seen[key] = 1;
      var group = btn.closest(".nav-group");
      var cap = group && $(".nav-cap", group);
      searchIndex.push({
        tab: btn.dataset.tab,
        label: label,
        hint: cap ? cap.firstChild.textContent.trim() : "后台"
      });
    });
    SEARCH_EXTRA.forEach(function (item) {
      if (!document.querySelector('.tabs button[data-tab="' + item.tab + '"]')) return;
      searchIndex.push(item);
    });
  }

  function openSearchPanel(panel, input) {
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function closeSearchPanel(panel, input) {
    panel.hidden = true;
    input.setAttribute("aria-expanded", "false");
    searchActive = -1;
  }

  function renderSearch(panel, input) {
    var q = input.value.trim().toLowerCase();
    panel.innerHTML = "";
    searchActive = -1;

    if (!q) {
      closeSearchPanel(panel, input);
      return;
    }

    var results = searchIndex.filter(function (item) {
      return (item.label + " " + item.hint + " " + item.tab).toLowerCase().indexOf(q) !== -1;
    }).slice(0, 8);

    if (!results.length) {
      panel.innerHTML = '<div class="studio-search-empty">没有匹配的后台模块</div>';
      openSearchPanel(panel, input);
      return;
    }

    results.forEach(function (item, index) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "studio-search-item" + (index === 0 ? " is-active" : "");
      btn.innerHTML = "<span>" + item.label + "</span><small>" + item.hint + "</small>";
      btn.addEventListener("mousedown", function (ev) {
        ev.preventDefault();
        chooseSearch(item, panel, input);
      });
      panel.appendChild(btn);
    });

    searchActive = 0;
    openSearchPanel(panel, input);
  }

  function chooseSearch(item, panel, input) {
    var tab = document.querySelector('.tabs button[data-tab="' + item.tab + '"]');
    if (tab) tab.click();
    closeSearchPanel(panel, input);
    input.value = "";
    input.blur();

    if (item.target) {
      window.setTimeout(function () {
        var el = document.querySelector(item.target);
        if (!el) return;
        var card = el.closest ? el.closest(".zfv-card") : null;
        (card || el).scrollIntoView({ behavior: "smooth", block: "center" });
        (card || el).classList.add("studio-flash");
        window.setTimeout(function () {
          (card || el).classList.remove("studio-flash");
        }, 1400);
      }, 260);
    }
  }

  function bindSearch(search) {
    var input = $("#studio-search", search);
    var panel = $("#studio-search-panel", search);
    if (!input || !panel) return;

    input.addEventListener("input", function () {
      renderSearch(panel, input);
    });

    input.addEventListener("focus", function () {
      if (input.value.trim()) renderSearch(panel, input);
    });

    input.addEventListener("keydown", function (ev) {
      var items = $$(".studio-search-item", panel);
      if (ev.key === "Escape") {
        closeSearchPanel(panel, input);
        input.blur();
        return;
      }
      if (ev.key === "ArrowDown" && items.length) {
        ev.preventDefault();
        searchActive = (searchActive + 1) % items.length;
      } else if (ev.key === "ArrowUp" && items.length) {
        ev.preventDefault();
        searchActive = (searchActive - 1 + items.length) % items.length;
      } else if (ev.key === "Enter" && items.length) {
        ev.preventDefault();
        var item = items[searchActive < 0 ? 0 : searchActive];
        if (item) item.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        return;
      } else {
        return;
      }
      items.forEach(function (el, i) {
        el.classList.toggle("is-active", i === searchActive);
      });
    });

    document.addEventListener("click", function (ev) {
      if (!search.contains(ev.target)) closeSearchPanel(panel, input);
    });

    document.addEventListener("keydown", function (ev) {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        input.focus();
        input.select();
      }
    });
  }

  /* ── 对外入口 ───────────────────────────────────────────── */
  function enhance() {
    buildTopbar();
    groupTabs();
    decorateTabs();
    buildSearchIndex();
  }

  function refresh() {
    decorateTabs();
    buildSearchIndex();
  }

  window.ZFSNAdminShell = {
    enhance: enhance,
    refresh: refresh,
    decorate: decorateTabs
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enhance);
  } else {
    enhance();
  }
})();
