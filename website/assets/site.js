// Setu website: theme switch, phone menu, feature tabs and the download page.
// No dependencies. The only network call is to the public GitHub API for the
// latest release (download page); if it fails, the links fall back to the
// release page on GitHub.

(function () {
  "use strict";

  var REPO = "SanowerTamjit/setu";
  var RELEASES = "https://github.com/" + REPO + "/releases/latest";

  // Theme switch
  var root = document.documentElement;
  var themeBtn = document.querySelector("[data-theme-toggle]");
  function currentTheme() {
    var set = root.getAttribute("data-theme");
    if (set) return set;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches
      ? "light"
      : "dark";
  }
  function labelTheme() {
    if (!themeBtn) return;
    var next = currentTheme() === "dark" ? "light" : "dark";
    themeBtn.setAttribute("aria-label", "Switch to " + next + " theme");
    themeBtn.setAttribute("title", "Switch to " + next + " theme");
  }
  if (themeBtn) {
    labelTheme();
    themeBtn.addEventListener("click", function () {
      var next = currentTheme() === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      try {
        localStorage.setItem("setu-theme", next);
      } catch (e) {
        /* not saved; fine */
      }
      labelTheme();
    });
  }

  // Phone menu
  var menuBtn = document.querySelector("[data-menu]");
  var links = document.getElementById("nav-links");
  if (menuBtn && links) {
    menuBtn.addEventListener("click", function () {
      var open = links.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    links.addEventListener("click", function (e) {
      if (e.target.closest("a")) {
        links.classList.remove("open");
        menuBtn.setAttribute("aria-expanded", "false");
      }
    });
  }

  // Feature tabs (WAI-ARIA tabs pattern)
  document.querySelectorAll("[role=tablist]").forEach(function (list) {
    var tabs = Array.prototype.slice.call(list.querySelectorAll("[role=tab]"));
    function select(tab, focus) {
      tabs.forEach(function (t) {
        var on = t === tab;
        t.setAttribute("aria-selected", on ? "true" : "false");
        t.tabIndex = on ? 0 : -1;
        var panel = document.getElementById(t.getAttribute("aria-controls"));
        if (panel) panel.hidden = !on;
      });
      if (focus) tab.focus();
    }
    tabs.forEach(function (tab, i) {
      tab.addEventListener("click", function () {
        select(tab, false);
      });
      tab.addEventListener("keydown", function (e) {
        var j = null;
        if (e.key === "ArrowRight") j = (i + 1) % tabs.length;
        if (e.key === "ArrowLeft") j = (i - 1 + tabs.length) % tabs.length;
        if (e.key === "Home") j = 0;
        if (e.key === "End") j = tabs.length - 1;
        if (j !== null) {
          e.preventDefault();
          select(tabs[j], true);
        }
      });
    });
  });

  // Download page: highlight this computer's system and link the latest files.
  var osCards = document.querySelectorAll("[data-os]");
  if (osCards.length) {
    var ua = (navigator.userAgent || "").toLowerCase();
    var mine = /windows/.test(ua)
      ? "windows"
      : /mac os|macintosh/.test(ua) && !/iphone|ipad/.test(ua)
        ? "macos"
        : /linux|x11/.test(ua) && !/android/.test(ua)
          ? "linux"
          : null;
    osCards.forEach(function (card) {
      if (card.getAttribute("data-os") === mine) card.classList.add("mine");
    });

    var versionEls = document.querySelectorAll("[data-version]");
    fetch("https://api.github.com/repos/" + REPO + "/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
    })
      .then(function (r) {
        if (!r.ok) throw new Error("status " + r.status);
        return r.json();
      })
      .then(function (rel) {
        var tag = typeof rel.tag_name === "string" ? rel.tag_name : "";
        if (!/^v\d+\.\d+\.\d+$/.test(tag)) return;
        var prefix = "https://github.com/" + REPO + "/releases/download/" + tag + "/";
        var names = {};
        (rel.assets || []).forEach(function (a) {
          if (a && typeof a.name === "string") names[a.name] = true;
        });
        versionEls.forEach(function (el) {
          el.textContent = tag.slice(1);
        });
        // Each link names its file by suffix; only link files that exist.
        document.querySelectorAll("[data-asset]").forEach(function (a) {
          var name = "Setu-" + tag.slice(1) + "-" + a.getAttribute("data-asset");
          if (a.hasAttribute("data-cli")) {
            name = "setu-cli-" + tag.slice(1) + "-" + a.getAttribute("data-asset");
          }
          if (names[name]) a.href = prefix + encodeURIComponent(name);
        });
      })
      .catch(function () {
        /* keep the links to the release page */
      });
    document.querySelectorAll("[data-asset]").forEach(function (a) {
      if (!a.getAttribute("href")) a.href = RELEASES;
    });
  }
})();
