// Setu website: the docs pages. The menu drawer on phones, "On this page"
// following the reader, copy buttons on code, heading links, full-size
// screenshots and the reading progress bar. No dependencies; works with the
// site's Content-Security-Policy (no inline code).
(function () {
  "use strict";

  var $ = function (s, el) {
    return (el || document).querySelector(s);
  };
  var $$ = function (s, el) {
    return Array.prototype.slice.call((el || document).querySelectorAll(s));
  };
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ------------------------------------------------------------ menu drawer

  var side = $("[data-docs-side]");
  var menu = $("[data-docs-menu]");
  var scrim = $("[data-docs-scrim]");
  function setDrawer(open) {
    if (!side || !menu) return;
    side.classList.toggle("open", open);
    if (scrim) scrim.classList.toggle("open", open);
    menu.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      var cur = $('a[aria-current="page"]', side) || $("a, button", side);
      if (cur) cur.focus({ preventScroll: true });
    }
  }
  if (menu) {
    menu.addEventListener("click", function () {
      setDrawer(!side.classList.contains("open"));
    });
  }
  if (scrim) scrim.addEventListener("click", function () { setDrawer(false); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && side && side.classList.contains("open")) {
      setDrawer(false);
      menu.focus();
    }
  });
  if (side) {
    side.addEventListener("click", function (e) {
      if (e.target.closest("[data-palette-open]")) setDrawer(false);
    });
    // Start the sidebar scrolled to the current page.
    var cur = $('a[aria-current="page"]', side);
    if (cur && cur.offsetTop > side.clientHeight - 80) side.scrollTop = cur.offsetTop - side.clientHeight / 3;
  }

  // ------------------------------------------------------------ copy buttons

  function copyText(text, done) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {});
    }
  }
  $$(".prose pre").forEach(function (pre) {
    var code = $("code", pre);
    if (!code) return;
    var b = document.createElement("button");
    b.type = "button";
    b.className = "code-copy";
    b.textContent = "Copy";
    b.setAttribute("aria-label", "Copy this code");
    b.addEventListener("click", function () {
      copyText(code.textContent, function () {
        b.textContent = "Copied";
        b.classList.add("done");
        setTimeout(function () {
          b.textContent = "Copy";
          b.classList.remove("done");
        }, 1600);
      });
    });
    pre.appendChild(b);
  });

  // Heading links copy the address of the section as well as jumping to it.
  $$(".prose .anchor").forEach(function (a) {
    a.addEventListener("click", function () {
      var url = location.href.split("#")[0] + a.getAttribute("href");
      copyText(url, function () {
        a.classList.add("copied");
        setTimeout(function () {
          a.classList.remove("copied");
        }, 1400);
      });
    });
  });

  // ------------------------------------------------------------ screenshots

  var box = $("[data-lightbox]");
  var boxImg = $("[data-lightbox-img]");
  var from = null;
  function closeBox() {
    if (!box || !box.classList.contains("open")) return;
    box.classList.remove("open");
    if (from && from.focus) from.focus({ preventScroll: true });
  }
  if (box && boxImg) {
    $$(".prose img").forEach(function (img) {
      img.setAttribute("tabindex", "0");
      img.setAttribute("role", "button");
      img.setAttribute("title", "Show full size");
      function open() {
        from = img;
        boxImg.src = img.currentSrc || img.src;
        boxImg.alt = img.alt;
        box.setAttribute("tabindex", "-1");
        box.classList.add("open");
        box.focus({ preventScroll: true });
      }
      img.addEventListener("click", open);
      img.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });
    box.addEventListener("click", closeBox);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeBox();
    });
  }

  // ------------------------------------------------------------ on this page

  var toc = $("[data-toc]");
  var links = toc ? $$("a", toc) : [];
  var heads = links
    .map(function (a) {
      return document.getElementById(decodeURIComponent(a.getAttribute("href").slice(1)));
    })
    .filter(Boolean);
  var progress = $("[data-progress]");
  var prose = $("[data-prose]");
  var ticking = false;

  function onScroll() {
    ticking = false;
    var y = window.scrollY + (parseInt(getComputedStyle(document.documentElement).getPropertyValue("--nav-h"), 10) || 68) + 40;
    var active = null;
    for (var i = 0; i < heads.length; i++) {
      if (heads[i].offsetTop <= y) active = heads[i];
      else break;
    }
    // At the very bottom, the last heading is the one being read.
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4 && heads.length) active = heads[heads.length - 1];
    links.forEach(function (a) {
      var on = active && a.getAttribute("href") === "#" + active.id;
      a.classList.toggle("active", !!on);
      if (on) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    });
    if (progress && prose) {
      var start = prose.offsetTop;
      var end = start + prose.offsetHeight - window.innerHeight;
      var p = end > start ? (window.scrollY - start) / (end - start) : 1;
      progress.style.transform = "scaleX(" + Math.max(0, Math.min(1, p)) + ")";
    }
  }
  window.addEventListener(
    "scroll",
    function () {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(onScroll);
      }
    },
    { passive: true }
  );
  window.addEventListener("resize", onScroll);
  onScroll();

  // Keyboard: [ and ] for the previous and next page.
  document.addEventListener("keydown", function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target.closest && e.target.closest("input, textarea, [contenteditable]"))) return;
    if ($(".palette.open")) return;
    var to = e.key === "[" ? $(".pager-prev") : e.key === "]" ? $(".pager-next") : null;
    if (to) location.href = to.getAttribute("href");
  });

  if (reduced) document.documentElement.style.scrollBehavior = "auto";
})();
