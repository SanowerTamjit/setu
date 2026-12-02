// Setu website: site-wide behaviour, shared by every page.
//
// Theme switch, sticky nav, phone menu, scroll reveals, the pointer light on
// cards, the hero window tilt, the command palette (Ctrl/Cmd+K), the GitHub
// star count, OS-aware download buttons, the film's play button and the
// download page's release links.
//
// No dependencies. Network: only the public GitHub API (repo and latest
// release), without credentials or referrer. If it fails, nothing breaks:
// the star count stays hidden and links point at the release page.
// Everything written into the page uses textContent, never HTML.

(function () {
  "use strict";

  var REPO = "SanowerTamjit/setu";
  var RELEASES = "https://github.com/" + REPO + "/releases/latest";
  var root = document.documentElement;
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  root.classList.add("js");

  function $(sel, ctx) {
    return (ctx || document).querySelector(sel);
  }
  function $$(sel, ctx) {
    return Array.prototype.slice.call((ctx || document).querySelectorAll(sel));
  }

  function api(path) {
    return fetch("https://api.github.com/repos/" + REPO + path, {
      headers: { Accept: "application/vnd.github+json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }).then(function (r) {
      if (!r.ok) throw new Error("status " + r.status);
      return r.json();
    });
  }

  // ------------------------------------------------------------ theme

  var themeBtn = $("[data-theme-toggle]");
  function currentTheme() {
    var set = root.getAttribute("data-theme");
    if (set) return set;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  function labelTheme() {
    if (!themeBtn) return;
    var next = currentTheme() === "dark" ? "light" : "dark";
    themeBtn.setAttribute("aria-label", "Switch to " + next + " theme");
    themeBtn.setAttribute("title", "Switch to " + next + " theme");
  }
  function toggleTheme() {
    var next = currentTheme() === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try {
      localStorage.setItem("setu-theme", next);
    } catch (e) {
      /* not saved; fine */
    }
    labelTheme();
  }
  if (themeBtn) {
    labelTheme();
    themeBtn.addEventListener("click", toggleTheme);
  }

  // ------------------------------------------------------------ nav

  var nav = $("[data-nav]");
  function onScroll() {
    if (nav) nav.classList.toggle("scrolled", window.scrollY > 8);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  var menuBtn = $("[data-menu]");
  var links = document.getElementById("nav-links");
  function closeMenu() {
    if (!links || !menuBtn) return;
    links.classList.remove("open");
    menuBtn.setAttribute("aria-expanded", "false");
  }
  if (menuBtn && links) {
    menuBtn.addEventListener("click", function () {
      var open = links.classList.toggle("open");
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    links.addEventListener("click", function (e) {
      if (e.target.closest("a")) closeMenu();
    });
  }

  // Mark the section in view in the nav.
  var navAnchors = $$('.nav-links a[href^="#"]');
  if (navAnchors.length && "IntersectionObserver" in window) {
    var byId = {};
    navAnchors.forEach(function (a) {
      byId[a.getAttribute("href").slice(1)] = a;
    });
    var spy = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          var a = byId[en.target.id];
          if (!a) return;
          if (en.isIntersecting) {
            navAnchors.forEach(function (x) {
              x.removeAttribute("aria-current");
            });
            a.setAttribute("aria-current", "location");
          }
        });
      },
      { rootMargin: "-45% 0px -50% 0px" }
    );
    Object.keys(byId).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) spy.observe(el);
    });
  }

  // ------------------------------------------------------------ reveal

  var reveals = $$(".reveal");
  if ("IntersectionObserver" in window && !reduced) {
    // Stagger siblings that come into view together.
    var io = new IntersectionObserver(
      function (entries) {
        var n = 0;
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          en.target.style.setProperty("--d", Math.min(n, 6) * 0.07 + "s");
          en.target.classList.add("in");
          io.unobserve(en.target);
          n++;
        });
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
    );
    reveals.forEach(function (el) {
      io.observe(el);
    });
  } else {
    reveals.forEach(function (el) {
      el.classList.add("in");
    });
  }

  // Count up the numbers in the stats row.
  $$("[data-count]").forEach(function (el) {
    var target = parseInt(el.getAttribute("data-count"), 10) || 0;
    var suffix = el.getAttribute("data-suffix") || "";
    if (reduced || !("IntersectionObserver" in window) || target === 0) return;
    el.textContent = "0" + suffix;
    var seen = new IntersectionObserver(function (entries) {
      if (!entries[0].isIntersecting) return;
      seen.disconnect();
      var start = performance.now();
      (function step(t) {
        var p = Math.min(1, (t - start) / 1100);
        var eased = 1 - Math.pow(1 - p, 3);
        el.textContent = Math.round(target * eased) + suffix;
        if (p < 1) requestAnimationFrame(step);
      })(start);
    });
    seen.observe(el);
  });

  // ------------------------------------------------------------ pointer light

  document.addEventListener(
    "pointermove",
    function (e) {
      var card = e.target.closest && e.target.closest(".card");
      if (!card) return;
      var r = card.getBoundingClientRect();
      card.style.setProperty("--mx", e.clientX - r.left + "px");
      card.style.setProperty("--my", e.clientY - r.top + "px");
    },
    { passive: true }
  );

  // ------------------------------------------------------------ hero window

  var stage = $("[data-stage-tilt]");
  if (stage) {
    var win = $(".window", stage);
    if (!reduced) {
      var ticking = false;
      var px = 0;
      var update = function () {
        ticking = false;
        var r = stage.getBoundingClientRect();
        var vh = window.innerHeight || 800;
        // Flat once its top reaches the upper third of the screen.
        var p = Math.max(0, Math.min(1, (r.top - vh * 0.2) / (vh * 0.6)));
        win.style.setProperty("--tilt-x", (p * 10).toFixed(2) + "deg");
        win.style.setProperty("--tilt-y", (px * 3).toFixed(2) + "deg");
      };
      var ask = function () {
        if (!ticking) {
          ticking = true;
          requestAnimationFrame(update);
        }
      };
      window.addEventListener("scroll", ask, { passive: true });
      window.addEventListener("resize", ask);
      stage.addEventListener("pointermove", function (e) {
        var r = stage.getBoundingClientRect();
        px = (e.clientX - r.left) / r.width - 0.5;
        ask();
      });
      stage.addEventListener("pointerleave", function () {
        px = 0;
        ask();
      });
      update();
    }
    var heroVideo = $("[data-hero-video]");
    if (heroVideo && reduced) {
      heroVideo.removeAttribute("autoplay");
      heroVideo.pause();
    }
  }

  // ------------------------------------------------------------ film

  var film = $("[data-film]");
  var play = $("[data-play]");
  if (film && play) {
    film.removeAttribute("controls");
    play.hidden = false;
    play.addEventListener("click", function () {
      play.hidden = true;
      film.setAttribute("controls", "");
      var p = film.play();
      if (p && p.catch) p.catch(function () {});
    });
  }

  // ------------------------------------------------------------ which system?

  var ua = (navigator.userAgent || "").toLowerCase();
  var myOS = /windows/.test(ua)
    ? "windows"
    : /mac os|macintosh/.test(ua) && !/iphone|ipad/.test(ua)
      ? "macos"
      : /linux|x11/.test(ua) && !/android/.test(ua)
        ? "linux"
        : null;
  var OS_NAME = { macos: "macOS", windows: "Windows", linux: "Linux" };
  if (myOS) {
    $$("[data-dl-label]").forEach(function (el) {
      el.textContent = "Download for " + OS_NAME[myOS];
    });
  }

  // ------------------------------------------------------------ GitHub stars

  var stars = $$("[data-stars]");
  if (stars.length) {
    api("")
      .then(function (repo) {
        var n = repo && typeof repo.stargazers_count === "number" ? repo.stargazers_count : null;
        if (n === null || n < 1) return;
        var txt = n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k" : String(n);
        stars.forEach(function (el) {
          el.textContent = txt;
        });
      })
      .catch(function () {});
  }

  // ------------------------------------------------------------ download page

  var osCards = $$("[data-os]");
  if (osCards.length) {
    osCards.forEach(function (card) {
      if (card.getAttribute("data-os") === myOS) card.classList.add("mine");
    });
    $$("[data-asset]").forEach(function (a) {
      if (!a.getAttribute("href")) a.href = RELEASES;
    });
    api("/releases/latest")
      .then(function (rel) {
        var tag = typeof rel.tag_name === "string" ? rel.tag_name : "";
        if (!/^v\d+\.\d+\.\d+$/.test(tag)) return;
        var ver = tag.slice(1);
        var prefix = "https://github.com/" + REPO + "/releases/download/" + tag + "/";
        var names = {};
        (rel.assets || []).forEach(function (a) {
          if (a && typeof a.name === "string") names[a.name] = true;
        });
        $$("[data-version]").forEach(function (el) {
          el.textContent = ver;
        });
        // Each link names its file by suffix; only link files that exist.
        $$("[data-asset]").forEach(function (a) {
          var name = (a.hasAttribute("data-cli") ? "setu-cli-" : "Setu-") + ver + "-" + a.getAttribute("data-asset");
          if (names[name]) a.href = prefix + encodeURIComponent(name);
        });
      })
      .catch(function () {
        /* keep the links to the release page */
      });
  }

  // ------------------------------------------------------------ copy buttons

  $$("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var target = document.getElementById(btn.getAttribute("data-copy"));
      if (!target || !navigator.clipboard) return;
      navigator.clipboard.writeText(target.textContent.replace(/^\s*#.*$/gm, "").trim()).then(function () {
        var was = btn.textContent;
        btn.textContent = "Copied";
        setTimeout(function () {
          btn.textContent = was;
        }, 1400);
      });
    });
  });

  // ------------------------------------------------------------ command palette

  var palette = $("[data-palette]");
  if (palette) setUpPalette(palette);

  function setUpPalette(box) {
    var input = $("[data-palette-input]", box);
    var list = $("[data-palette-list]", box);
    var opener = $$("[data-palette-open]");
    var isMac = /mac|iphone|ipad/.test((navigator.platform || ua).toLowerCase());
    $$("[data-kbd]").forEach(function (k) {
      k.textContent = isMac ? "⌘K" : "Ctrl K";
    });

    // Pages in folders (the docs) say how far the site's root is.
    var root = document.body.getAttribute("data-root") || "";
    if (!/^(\.\.\/)*$/.test(root)) root = "";
    var onHome = !!document.getElementById("try");
    var home = onHome ? "" : root || "./";
    var DOCS = root + "docs/";
    var items = [
      { t: "Features", s: "Section", href: home + "#features" },
      { t: "Try it in your browser", s: "Section", href: home + "#try" },
      { t: "Guided tour of the app", s: "Section", href: home + "#tour" },
      { t: "Watch the video tour", s: "Section", href: home + "#video" },
      { t: "Security", s: "Section", href: home + "#security" },
      { t: "Editions: Community and Enterprise", s: "Section", href: home + "#editions" },
      { t: "Roadmap", s: "Section", href: home + "#roadmap" },
      { t: "Download Setu", s: "Page", href: root + "download.html", teal: true },
      { t: "Setu Enterprise", s: "Page", href: root + "enterprise.html", teal: true },
      { t: "Talk to us about Enterprise", s: "Page", href: root + "enterprise.html#contact", teal: true },
      { t: "Documentation", s: "Docs", href: DOCS, teal: true },
      { t: "User guide", s: "Docs", href: DOCS + "user/", teal: true },
      { t: "Getting started", s: "Docs", href: DOCS + "user/getting-started.html", teal: true },
      { t: "Developer guide", s: "Docs", href: DOCS + "developer/", teal: true },
      { t: "Threat model", s: "Docs", href: DOCS + "security/threat-model.html", teal: true },
      { t: "Source code on GitHub", s: "Link", href: "https://github.com/" + REPO, teal: true },
      { t: "Switch light or dark theme", s: "Action", run: toggleTheme },
    ];
    var shown = [];
    var sel = 0;
    var lastFocus = null;

    // Every section of the docs, from docs/search-index.js (loaded on every
    // page; the search still works without it).
    function docHits(q) {
      var index = window.SETU_DOCS;
      if (!q || !Array.isArray(index)) return [];
      var words = q.split(/\s+/).filter(Boolean);
      var hits = [];
      index.forEach(function (d) {
        var head = (d.t + " " + d.h).toLowerCase();
        var all = head + " " + String(d.x).toLowerCase();
        var score = 0;
        for (var i = 0; i < words.length; i++) {
          if (all.indexOf(words[i]) < 0) return;
          score += head.indexOf(words[i]) > -1 ? 3 : 1;
        }
        if (!d.h) score += 1;
        if (typeof d.u !== "string" || !/^docs\/[a-z0-9/._-]+(#[\w-]+)?$/.test(d.u)) return;
        hits.push({ t: d.h ? d.h : d.t, s: d.h ? d.t : d.g, href: root + d.u, score: score, doc: true, x: d.x });
      });
      hits.sort(function (a, b) {
        return b.score - a.score;
      });
      return hits.slice(0, 24);
    }

    function draw() {
      var q = input.value.trim().toLowerCase();
      shown = items
        .filter(function (it) {
          return !q || (it.t + " " + it.s).toLowerCase().indexOf(q) > -1;
        })
        .concat(docHits(q));
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      list.textContent = "";
      if (!shown.length) {
        var none = document.createElement("li");
        none.textContent = "Nothing matches. Try “vault”, “jump host” or “download”.";
        list.appendChild(none);
        input.removeAttribute("aria-activedescendant");
        return;
      }
      shown.forEach(function (it, i) {
        var li = document.createElement("li");
        li.id = "pal-" + i;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", i === sel ? "true" : "false");
        var g = document.createElement("i");
        g.className = it.teal ? "g t" : "g";
        li.appendChild(g);
        li.appendChild(document.createTextNode(it.t));
        if (it.doc) {
          li.className = "doc";
          var x = document.createElement("span");
          x.className = "x";
          x.textContent = String(it.x || "").slice(0, 110);
          li.appendChild(x);
        }
        var small = document.createElement("small");
        small.textContent = it.s;
        li.appendChild(small);
        li.addEventListener("click", function () {
          choose(i);
        });
        li.addEventListener("mousemove", function () {
          if (sel !== i) {
            sel = i;
            mark();
          }
        });
        list.appendChild(li);
      });
      mark();
    }
    function mark() {
      $$("li[role=option]", list).forEach(function (li, i) {
        li.setAttribute("aria-selected", i === sel ? "true" : "false");
        if (i === sel) li.scrollIntoView({ block: "nearest" });
      });
      input.setAttribute("aria-activedescendant", "pal-" + sel);
    }
    function choose(i) {
      var it = shown[i];
      if (!it) return;
      close();
      if (it.run) it.run();
      else window.location.href = it.href;
    }
    function open() {
      lastFocus = document.activeElement;
      closeMenu();
      box.classList.add("open");
      input.value = "";
      sel = 0;
      draw();
      input.focus();
    }
    function close() {
      box.classList.remove("open");
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }

    opener.forEach(function (b) {
      b.addEventListener("click", open);
    });
    input.addEventListener("input", function () {
      sel = 0;
      draw();
    });
    input.addEventListener("keydown", function (e) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        sel = (sel + 1) % Math.max(1, shown.length);
        mark();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        sel = (sel - 1 + shown.length) % Math.max(1, shown.length);
        mark();
      } else if (e.key === "Enter") {
        e.preventDefault();
        choose(sel);
      } else if (e.key === "Tab") {
        e.preventDefault(); // keep focus inside the dialog
      }
    });
    box.addEventListener("click", function (e) {
      if (e.target === box) close();
    });
    document.addEventListener("keydown", function (e) {
      var k = (e.key || "").toLowerCase();
      if ((e.metaKey || e.ctrlKey) && k === "k") {
        e.preventDefault();
        if (box.classList.contains("open")) close();
        else open();
      } else if (k === "escape" && box.classList.contains("open")) {
        close();
      } else if (k === "/" && !box.classList.contains("open") && !e.target.closest("input, textarea")) {
        e.preventDefault();
        open();
      }
    });
  }
})();
