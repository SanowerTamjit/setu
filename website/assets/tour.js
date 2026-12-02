// Setu website: the interactive parts of the home page.
//
// 1. "Try it": a simulated terminal. Nothing is executed and nothing leaves the
//    page: every command maps to canned output below. What people type is only
//    ever compared against that list and written back with textContent.
// 2. The guided tour: real screenshots, job by job, that plays on its own
//    until someone clicks.
// 3. Small live visuals in the feature cards (sparklines, workflow steps).
// No dependencies.

(function () {
  "use strict";

  // ---------------------------------------------------------------- try it

  var term = document.getElementById("try-term");
  if (term) setUpTerminal(term);

  function setUpTerminal(root) {
    var screen = root.querySelector("[data-screen]");
    var form = root.querySelector("form");
    var input = root.querySelector("input");
    var promptEl = root.querySelector("[data-prompt]");
    var chips = root.querySelector("[data-chips]");
    var titleEl = root.querySelector("[data-title]");
    var missionList = document.querySelector("[data-missions]");
    var missionsDone = document.querySelector("[data-missions-done]");
    var MISSIONS = ["connect", "diagnose", "fix", "secrets"];
    // The command that moves each mission on, highlighted in the chips.
    var NEXT = { connect: "ssh web-01", diagnose: "systemctl status nginx", fix: "sudo systemctl restart nginx", secrets: "cat .env" };
    var done = {};

    function complete(id) {
      if (done[id] || !missionList) return;
      done[id] = true;
      var li = missionList.querySelector('[data-mission="' + id + '"]');
      if (li) li.classList.add("done");
      var all = MISSIONS.every(function (m) {
        return done[m];
      });
      if (all && missionsDone) missionsDone.textContent = "All four done. That is the Setu way: checked, hidden, and asked before it runs.";
    }
    // Mark the first mission not yet done; clicking it runs its command.
    function markCurrent() {
      if (!missionList) return;
      var first = true;
      MISSIONS.forEach(function (m) {
        var li = missionList.querySelector('[data-mission="' + m + '"]');
        if (!li) return;
        var on = first && !done[m];
        if (!done[m]) first = false;
        li.classList.toggle("current", on);
      });
    }
    if (missionList) {
      missionList.addEventListener("click", function (e) {
        var li = e.target.closest("li.current");
        if (!li) return;
        run(state.trusting ? "y" : NEXT[li.getAttribute("data-mission")]);
      });
    }
    function nextCommand() {
      for (var i = 0; i < MISSIONS.length; i++) {
        if (!done[MISSIONS[i]]) return NEXT[MISSIONS[i]];
      }
      return null;
    }

    var LOCAL = "you@laptop ~ $";
    var REMOTE = "ops@web-01:~$";
    var state = { where: "local", trusting: false, nginx: "failed" };

    // Each line is [text, class]. Classes colour the output.
    var C = { ok: "t-ok", warn: "t-warn", bad: "t-bad", dim: "t-dim", acc: "t-acc", hint: "t-hint" };

    var local = {
      help: function () {
        return [
          ["Commands this demo knows:", C.dim],
          ["  setu doctor     check your SSH setup", ""],
          ["  setu hosts      list saved hosts", ""],
          ["  ssh web-01      connect to a server", ""],
          ["  clear           clear the screen", ""],
        ];
      },
      "setu doctor": function () {
        return [
          ["Checking your SSH setup…", C.dim],
          ["✓ ~/.ssh is 0700 and your keys are 0600", C.ok],
          ["✓ ssh-agent is running with 2 keys", C.ok],
          ["✓ ~/.ssh/config parses (14 hosts)", C.ok],
          ["! known_hosts has 3 entries for hosts you deleted", C.warn],
          ["  fix: setu doctor --fix known-hosts", C.dim],
          ["1 thing to tidy up, nothing broken.", ""],
        ];
      },
      "setu hosts": function () {
        return [
          ["FOLDER          NAME          ADDRESS", C.dim],
          ["Production/Web  web-01        ops@10.0.0.11", ""],
          ["Production/Data db-primary    postgres@10.0.0.20 via bastion", ""],
          ["Staging         staging-api   deploy@10.0.1.5", ""],
          ["3 hosts from hosts.toml (imported from ~/.ssh/config)", C.dim],
        ];
      },
      "ssh web-01": function () {
        state.trusting = true;
        return [
          ["Connecting to ops@10.0.0.11 …", C.dim],
          ["Setu has not seen web-01 before.", C.warn],
          ["Its key fingerprint is:", ""],
          ["  SHA256:7Qh3kT0b9mYxw1V2rC8pF4aLzN6sE5uJdGiHoK2Xc+E (ED25519)", C.acc],
          ["Check it with the server's owner. Trust and save it? [y/N]", ""],
        ];
      },
    };

    var remote = {
      help: function () {
        return [
          ["Commands this demo knows on web-01:", C.dim],
          ["  uptime                     how busy is it?", ""],
          ["  df -h                      what fills the disks?", ""],
          ["  systemctl status nginx     is the web server up?", ""],
          ["  sudo systemctl restart nginx", ""],
          ["  cat .env                   see how secrets are hidden", ""],
          ["  exit                       back to your laptop", ""],
        ];
      },
      uptime: function () {
        return [[" 10:42:07 up 41 days,  3:12,  1 user,  load average: 0.31, 0.27, 0.22", ""]];
      },
      "df -h": function () {
        return [
          ["Filesystem      Size  Used Avail Use% Mounted on", C.dim],
          ["/dev/vda1        80G   71G  9.0G  89% /", C.warn],
          ["/dev/vdb1       200G   48G  152G  24% /data", ""],
          ["Setu tip: Server → Disk shows what fills / folder by folder.", C.hint],
        ];
      },
      "systemctl status nginx": function () {
        if (state.nginx === "failed") {
          complete("diagnose");
          return [
            ["● nginx.service - A high performance web server", ""],
            ["     Active: failed (Result: exit-code) since 10:31:55", C.bad],
            ["   nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)", C.bad],
            ["Setu tip: Problems lists failed services on all your hosts in one place.", C.hint],
          ];
        }
        return [
          ["● nginx.service - A high performance web server", ""],
          ["     Active: active (running) since 10:43:12", C.ok],
        ];
      },
      "sudo systemctl restart nginx": function () {
        state.nginx = "running";
        complete("fix");
        return [
          ["[sudo] password for ops: ********", C.dim],
          ["(Setu typed the password from your vault; it never shows on screen.)", C.hint],
          ["Restarted.", C.ok],
          ["Setu tip: Server → Services does this with a click and shows this exact command first.", C.hint],
        ];
      },
      "cat .env": function () {
        complete("secrets");
        return [
          ["APP_ENV=production", ""],
          ["DB_HOST=10.0.0.20", ""],
          ["DB_PASSWORD=████████████████", ""],
          ["AWS_SECRET_ACCESS_KEY=████████████████████", ""],
          ["Setu covers secrets in terminal output. Copying still gives the real text.", C.hint],
        ];
      },
      exit: function () {
        state.where = "local";
        return [["Connection to web-01 closed.", C.dim]];
      },
    };

    var SUGGEST = {
      local: ["setu doctor", "setu hosts", "ssh web-01"],
      trusting: ["y", "n"],
      remote: ["systemctl status nginx", "sudo systemctl restart nginx", "df -h", "cat .env", "exit"],
    };

    // Runs of █ stand for a secret: shown as a striped bar, like the app does.
    function line(text, cls) {
      var div = document.createElement("div");
      if (cls) div.className = cls;
      String(text)
        .split(/(█+)/)
        .forEach(function (part) {
          if (!part) return;
          if (part.charAt(0) === "█") {
            var bar = document.createElement("span");
            bar.className = "t-mask";
            bar.setAttribute("role", "img");
            bar.setAttribute("aria-label", "hidden secret");
            bar.textContent = part.replace(/█/g, "\u00a0");
            div.appendChild(bar);
          } else {
            div.appendChild(document.createTextNode(part));
          }
        });
      screen.appendChild(div);
    }

    function echo(cmd) {
      var div = document.createElement("div");
      var p = document.createElement("span");
      p.className = state.where === "remote" ? "t-ok" : "t-acc";
      p.textContent = (state.trusting ? "" : currentPrompt() + " ");
      div.appendChild(p);
      div.appendChild(document.createTextNode(cmd));
      screen.appendChild(div);
    }

    function welcome() {
      line("Welcome to the Setu demo terminal. Nothing here runs on a real machine.", C.dim);
      line("\u00a0", C.dim);
      line("web-01 is a pretend server: its web server is down and its disk is filling up.", "");
      line("First mission: connect to it. Click the highlighted command below, or type help.", C.hint);
      line("\u00a0", C.dim);
    }

    function currentPrompt() {
      return state.where === "remote" ? REMOTE : LOCAL;
    }

    function render() {
      promptEl.textContent = state.trusting ? "Trust? [y/N]" : currentPrompt();
      promptEl.className = state.where === "remote" ? "t-ok" : "t-acc";
      if (titleEl) titleEl.textContent = state.where === "remote" ? "web-01 · connected" : "Local terminal";
      root.setAttribute("data-where", state.where);
      var list = state.trusting ? SUGGEST.trusting : SUGGEST[state.where];
      var hint = state.trusting ? "y" : nextCommand();
      chips.textContent = "";
      list.forEach(function (c) {
        if (c === "systemctl status nginx" || c === "sudo systemctl restart nginx") {
          // Show restart only while nginx is down, status always.
          if (c.indexOf("restart") > -1 && state.nginx !== "failed") return;
        }
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = c;
        if (c === hint) b.className = "next";
        b.addEventListener("click", function () {
          run(c);
          input.focus({ preventScroll: true });
        });
        chips.appendChild(b);
      });
      markCurrent();
      screen.scrollTop = screen.scrollHeight;
    }

    function run(raw) {
      var cmd = String(raw).trim().replace(/\s+/g, " ").slice(0, 120);
      if (state.trusting) {
        echo(cmd);
        state.trusting = false;
        if (/^y(es)?$/i.test(cmd)) {
          state.where = "remote";
          complete("connect");
          line("Saved to known_hosts. Setu will stop you if this key ever changes.", C.ok);
          line("Last login: Tue Dec  1 18:02:11 2026 from 10.0.0.2", C.dim);
        } else {
          line("Not connected. Setu never trusts a host for you.", C.warn);
        }
        render();
        return;
      }
      if (cmd === "") {
        render();
        return;
      }
      echo(cmd);
      if (cmd === "clear") {
        screen.textContent = "";
        render();
        return;
      }
      var table = state.where === "remote" ? remote : local;
      var out = Object.prototype.hasOwnProperty.call(table, cmd) ? table[cmd]() : null;
      if (out) {
        out.forEach(function (l) {
          line(l[0], l[1]);
        });
      } else if (/^ssh\s/.test(cmd) && state.where === "local") {
        line("This demo only knows web-01. Try: ssh web-01", C.dim);
      } else {
        line("This is a demo and knows a few commands. Type help, or pick one below.", C.dim);
      }
      render();
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var v = input.value;
      input.value = "";
      run(v);
    });

    root.querySelector("[data-reset]").addEventListener("click", function () {
      state = { where: "local", trusting: false, nginx: "failed" };
      done = {};
      if (missionList) {
        missionList.querySelectorAll(".done").forEach(function (li) {
          li.classList.remove("done");
        });
      }
      if (missionsDone) missionsDone.textContent = "";
      screen.textContent = "";
      welcome();
      render();
    });

    welcome();
    render();
  }


  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Run fn(true/false) as el comes into or leaves view.
  function whenVisible(el, fn) {
    if (!("IntersectionObserver" in window)) {
      fn(true);
      return;
    }
    new IntersectionObserver(
      function (entries) {
        fn(entries[0].isIntersecting);
      },
      { threshold: 0.25 }
    ).observe(el);
  }

  // ---------------------------------------------------------------- tour

  var tour = document.querySelector("[data-tour]");
  if (tour) setUpTour(tour);

  function setUpTour(root) {
    var tasks = Array.prototype.slice.call(root.querySelectorAll("[data-task]"));
    var img = root.querySelector("[data-tour-img]");
    var list = root.querySelector("[data-steps]");
    var shotTitle = root.querySelector("[data-shot-title]");
    var live = root.querySelector("[data-live]");
    var tabs = root.querySelector(".tour-tabs");
    var count = root.querySelector("[data-tour-count]");
    var pauseBtn = root.querySelector("[data-tour-pause]");
    var zoom = root.querySelector("[data-tour-zoom]");
    var zoomImg = root.querySelector("[data-tour-zoom-img]");
    var STEP_MS = 6500;
    var SAFE_IMG = /^[a-z0-9-]+\.png$/;
    var current = tasks[0];
    var index = 0;
    var auto = !reduced; // plays on its own until someone takes over
    var visible = false;
    var started = 0;
    var raf = 0;

    function stepsOf(task) {
      // Screenshot names are plain file names in images/; anything else is
      // dropped rather than put into a URL.
      return Array.prototype.slice
        .call(task.querySelectorAll("template[data-step]"))
        .filter(function (t) {
          return SAFE_IMG.test(t.getAttribute("data-img") || "");
        })
        .map(function (t) {
          return {
            img: t.getAttribute("data-img"),
            alt: t.getAttribute("data-alt") || "",
            title: t.getAttribute("data-title") || "",
            text: t.getAttribute("data-text") || "",
          };
        });
    }

    function label(task) {
      return task.textContent.replace(/\s+/g, " ").trim();
    }

    function setImage(s) {
      // Only a plain file name in images/ goes into the URL (checked again here).
      if (!SAFE_IMG.test(s.img)) return;
      var src = "images/" + encodeURIComponent(s.img);
      if (img.getAttribute("src") === src) return;
      img.classList.add("fade");
      var next = new Image();
      next.onload = next.onerror = function () {
        img.src = src;
        img.alt = s.alt;
        img.classList.remove("fade");
      };
      next.src = src;
    }

    function show(task, i, announce) {
      var steps = stepsOf(task);
      if (!steps.length) return;
      index = Math.max(0, Math.min(i, steps.length - 1));
      current = task;
      tasks.forEach(function (t) {
        var on = t === task;
        t.setAttribute("aria-pressed", on ? "true" : "false");
        var bar = t.querySelector(".prog");
        if (bar) bar.style.width = "0";
      });
      var s = steps[index];
      setImage(s);
      if (shotTitle) shotTitle.textContent = "Setu · " + s.title;
      if (count) count.textContent = index + 1 + " / " + steps.length;
      // Keep the chosen job in view in the tab strip (it scrolls on phones),
      // without scrolling the page.
      if (tabs && tabs.scrollWidth > tabs.clientWidth) {
        var left = task.offsetLeft - tabs.offsetLeft - 16;
        tabs.scrollTo({ left: Math.max(0, left), behavior: reduced ? "auto" : "smooth" });
      }

      list.textContent = "";
      steps.forEach(function (st, j) {
        var li = document.createElement("li");
        var b = document.createElement("button");
        b.type = "button";
        if (j === index) b.setAttribute("aria-current", "step");
        var n = document.createElement("span");
        n.className = "n";
        n.textContent = String(j + 1);
        var t = document.createElement("b");
        t.textContent = st.title;
        var p = document.createElement("span");
        p.className = "d";
        p.textContent = st.text;
        b.appendChild(n);
        b.appendChild(t);
        b.appendChild(p);
        if (j === index) {
          var sb = document.createElement("span");
          sb.className = "bar";
          sb.setAttribute("aria-hidden", "true");
          b.appendChild(sb);
        }
        b.addEventListener("click", function () {
          takeOver();
          show(task, j, true);
        });
        li.appendChild(b);
        list.appendChild(li);
      });
      if (announce && live) live.textContent = label(task) + ", step " + (index + 1) + " of " + steps.length + ": " + s.title;
      started = performance.now();
      paintProgress();
    }

    function advance() {
      var n = stepsOf(current).length;
      if (index < n - 1) show(current, index + 1, false);
      else show(tasks[(tasks.indexOf(current) + 1) % tasks.length], 0, false);
    }

    function paintProgress(now) {
      var bar = current.querySelector(".prog");
      if (!bar) return;
      var n = stepsOf(current).length || 1;
      var within = auto && visible ? Math.min(1, ((now || performance.now()) - started) / STEP_MS) : 1;
      bar.style.width = ((index + within) / n) * 100 + "%";
      var stepBar = list.querySelector(".bar");
      if (stepBar) stepBar.style.width = auto ? within * 100 + "%" : "0";
    }

    function loop(now) {
      raf = 0;
      if (!auto || !visible) return;
      if (now - started >= STEP_MS) advance();
      paintProgress(now);
      raf = requestAnimationFrame(loop);
    }

    function takeOver() {
      auto = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (pauseBtn) {
        pauseBtn.setAttribute("aria-pressed", "true");
        pauseBtn.setAttribute("aria-label", "Play the tour");
      }
      paintProgress();
    }

    function resume() {
      auto = true;
      if (pauseBtn) {
        pauseBtn.setAttribute("aria-pressed", "false");
        pauseBtn.setAttribute("aria-label", "Pause the tour");
      }
      started = performance.now();
      if (visible && !raf) raf = requestAnimationFrame(loop);
    }

    function step(by) {
      var steps = stepsOf(current);
      var t = tasks.indexOf(current);
      var i = index + by;
      if (i >= steps.length) {
        t = (t + 1) % tasks.length;
        i = 0;
      } else if (i < 0) {
        t = (t - 1 + tasks.length) % tasks.length;
        i = stepsOf(tasks[t]).length - 1;
      }
      show(tasks[t], i, true);
    }

    var prevBtn = root.querySelector("[data-tour-prev]");
    var nextBtn = root.querySelector("[data-tour-next]");
    if (prevBtn) prevBtn.addEventListener("click", function () { takeOver(); step(-1); });
    if (nextBtn) nextBtn.addEventListener("click", function () { takeOver(); step(1); });
    if (pauseBtn && !auto) {
      pauseBtn.setAttribute("aria-pressed", "true");
      pauseBtn.setAttribute("aria-label", "Play the tour");
    }
    if (pauseBtn) {
      pauseBtn.addEventListener("click", function () {
        if (auto) takeOver();
        else resume();
      });
    }

    // Click the screenshot to see it full size.
    var zoomFrom = null;
    function closeZoom() {
      if (!zoom || !zoom.classList.contains("open")) return;
      zoom.classList.remove("open");
      if (zoomFrom && zoomFrom.focus) zoomFrom.focus({ preventScroll: true });
    }
    if (zoom && zoomImg) {
      img.setAttribute("tabindex", "0");
      img.setAttribute("role", "button");
      img.setAttribute("aria-label", "Show the screenshot full size");
      var openZoom = function () {
        zoomFrom = document.activeElement;
        zoomImg.src = img.src;
        zoomImg.alt = img.alt;
        zoom.setAttribute("tabindex", "-1");
        zoom.classList.add("open");
        zoom.focus({ preventScroll: true });
      };
      img.addEventListener("click", openZoom);
      img.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openZoom();
        }
      });
      zoom.addEventListener("click", closeZoom);
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") closeZoom();
      });
    }

    tasks.forEach(function (t) {
      t.addEventListener("click", function () {
        takeOver();
        show(t, 0, true);
      });
    });
    root.addEventListener("keydown", function (e) {
      var i = tasks.indexOf(e.target);
      if (i < 0) return;
      var j = null;
      if (e.key === "ArrowRight") j = (i + 1) % tasks.length;
      if (e.key === "ArrowLeft") j = (i - 1 + tasks.length) % tasks.length;
      if (j === null) return;
      e.preventDefault();
      tasks[j].focus();
      tasks[j].click();
    });
    // Touching the screenshot stops the autoplay too.
    root.addEventListener("pointerdown", function (e) {
      if (e.target.closest(".tour-shot") && !e.target.closest("[data-tour-pause]")) takeOver();
    });
    whenVisible(root, function (v) {
      visible = v;
      if (v && auto && !raf) {
        started = performance.now();
        raf = requestAnimationFrame(loop);
      }
    });
    show(tasks[0], 0, false);
  }

  // ---------------------------------------------------------------- live cards

  var sparks = document.querySelector("[data-sparks]");
  if (sparks) setUpSparks(sparks);

  function setUpSparks(box) {
    var W = 120;
    var H = 54;
    var N = 28;
    var cfg = [
      { base: 34, jitter: 14, fmt: function (v) { return Math.round(v) + "%"; } },
      { base: 61, jitter: 4, fmt: function (v) { return Math.round(v) + "%"; } },
      { base: 42, jitter: 22, fmt: function (v) { return (v / 10).toFixed(1) + " MB/s"; } },
    ];
    var charts = Array.prototype.slice.call(box.querySelectorAll(".spark")).map(function (el, k) {
      var c = cfg[k] || cfg[0];
      var data = [];
      var v = c.base;
      for (var i = 0; i < N; i++) {
        v = clamp(v + (Math.random() - 0.5) * c.jitter, 4, 96);
        data.push(v);
      }
      return { el: el, c: c, data: data, line: el.querySelector(".l"), fill: el.querySelector(".f"), val: el.querySelector("[data-val]") };
    });
    function clamp(x, a, b) {
      return Math.max(a, Math.min(b, x));
    }
    function draw(ch) {
      var pts = ch.data.map(function (v, i) {
        return [(i / (N - 1)) * W, H - 3 - (v / 100) * (H - 6)];
      });
      var d = pts
        .map(function (p, i) {
          return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
        })
        .join(" ");
      ch.line.setAttribute("d", d);
      ch.fill.setAttribute("d", d + " L " + W + " " + H + " L 0 " + H + " Z");
      ch.val.textContent = ch.c.fmt(ch.data[N - 1]);
    }
    function tick() {
      charts.forEach(function (ch) {
        var last = ch.data[N - 1];
        var pull = (ch.c.base - last) * 0.25;
        ch.data.push(clamp(last + pull + (Math.random() - 0.5) * ch.c.jitter, 4, 96));
        ch.data.shift();
        draw(ch);
      });
    }
    charts.forEach(draw);
    if (reduced) return;
    var timer = 0;
    whenVisible(box, function (v) {
      if (v && !timer) timer = setInterval(tick, 900);
      if (!v && timer) {
        clearInterval(timer);
        timer = 0;
      }
    });
  }

  var flow = document.querySelector("[data-flow]");
  if (flow) setUpFlow(flow);

  function setUpFlow(box) {
    var nodes = Array.prototype.slice.call(box.querySelectorAll(".flow-node"));
    // Each frame lists the class of every node: done steps stay lit, the
    // approval step waits a beat for a person.
    var frames = [
      ["on", "", "", ""],
      ["on", "on", "", ""],
      ["on", "on", "wait", ""],
      ["on", "on", "wait", ""],
      ["on", "on", "on", ""],
      ["on", "on", "on", "on"],
      ["on", "on", "on", "on"],
      ["", "", "", ""],
    ];
    var f = 0;
    function paint() {
      nodes.forEach(function (n, i) {
        n.classList.toggle("on", frames[f][i] === "on");
        n.classList.toggle("wait", frames[f][i] === "wait");
      });
    }
    if (reduced) {
      f = 2;
      paint();
      return;
    }
    var timer = 0;
    whenVisible(box, function (v) {
      if (v && !timer) {
        timer = setInterval(function () {
          f = (f + 1) % frames.length;
          paint();
        }, 900);
      }
      if (!v && timer) {
        clearInterval(timer);
        timer = 0;
      }
    });
    paint();
  }
})();
