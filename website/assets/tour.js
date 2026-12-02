// Setu website: the interactive parts of the home page.
//
// 1. "Try it": a simulated terminal. Nothing is executed and nothing leaves the
//    page: every command maps to canned output below. What people type is only
//    ever compared against that list and written back with textContent.
// 2. "What can I do?": a clickable tour of real screenshots, task by task.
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
        return [
          ["[sudo] password for ops: ********", C.dim],
          ["(Setu typed the password from your vault; it never shows on screen.)", C.hint],
          ["Restarted.", C.ok],
          ["Setu tip: Server → Services does this with a click and shows this exact command first.", C.hint],
        ];
      },
      "cat .env": function () {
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

    function currentPrompt() {
      return state.where === "remote" ? REMOTE : LOCAL;
    }

    function render() {
      promptEl.textContent = state.trusting ? "Trust? [y/N]" : currentPrompt();
      promptEl.className = state.where === "remote" ? "t-ok" : "t-acc";
      if (titleEl) titleEl.textContent = state.where === "remote" ? "web-01 · connected" : "Local terminal";
      var list = state.trusting ? SUGGEST.trusting : SUGGEST[state.where];
      chips.textContent = "";
      list.forEach(function (c) {
        if (c === "systemctl status nginx" || c === "sudo systemctl restart nginx") {
          // Show restart only while nginx is down, status always.
          if (c.indexOf("restart") > -1 && state.nginx !== "failed") return;
        }
        var b = document.createElement("button");
        b.type = "button";
        b.textContent = c;
        b.addEventListener("click", function () {
          run(c);
          input.focus({ preventScroll: true });
        });
        chips.appendChild(b);
      });
      screen.scrollTop = screen.scrollHeight;
    }

    function run(raw) {
      var cmd = String(raw).trim().replace(/\s+/g, " ").slice(0, 120);
      if (state.trusting) {
        echo(cmd);
        state.trusting = false;
        if (/^y(es)?$/i.test(cmd)) {
          state.where = "remote";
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
      screen.textContent = "";
      line("Welcome to the Setu demo terminal. Nothing here runs on a real machine.", C.dim);
      line("Click a suggestion below, or type help.", C.dim);
      render();
    });

    line("Welcome to the Setu demo terminal. Nothing here runs on a real machine.", C.dim);
    line("Click a suggestion below, or type help.", C.dim);
    render();
  }

  // ---------------------------------------------------------------- tour

  var tour = document.getElementById("tour");
  if (tour) setUpTour(tour);

  function setUpTour(root) {
    var tasks = Array.prototype.slice.call(root.querySelectorAll("[data-task]"));
    var img = root.querySelector("[data-tour-img]");
    var stepTitle = root.querySelector("[data-step-title]");
    var stepText = root.querySelector("[data-step-text]");
    var counter = root.querySelector("[data-step-count]");
    var dots = root.querySelector("[data-dots]");
    var prev = root.querySelector("[data-prev]");
    var next = root.querySelector("[data-next]");
    var live = root.querySelector("[data-live]");
    var current = null;
    var index = 0;

    function stepsOf(task) {
      // Screenshot names are plain file names in images/; anything else is
      // dropped rather than put into a URL.
      var SAFE_IMG = /^[a-z0-9-]+\.png$/;
      return Array.prototype.slice
        .call(task.querySelectorAll("template[data-step]"))
        .filter(function (t) {
          return SAFE_IMG.test(t.getAttribute("data-img") || "");
        })
        .map(function (t) {
        return {
          img: t.getAttribute("data-img"),
          alt: t.getAttribute("data-alt"),
          title: t.getAttribute("data-title"),
          text: t.getAttribute("data-text"),
        };
      });
    }

    function show(task, i) {
      var steps = stepsOf(task);
      if (!steps.length) return;
      index = Math.max(0, Math.min(i, steps.length - 1));
      current = task;
      tasks.forEach(function (t) {
        t.setAttribute("aria-pressed", t === task ? "true" : "false");
      });
      var s = steps[index];
      // Only a plain file name in images/ goes into the URL (checked again here).
      if (/^[a-z0-9-]+\.png$/.test(s.img)) img.src = "images/" + encodeURIComponent(s.img);
      img.alt = s.alt;
      stepTitle.textContent = s.title;
      stepText.textContent = s.text;
      counter.textContent = "Step " + (index + 1) + " of " + steps.length;
      prev.disabled = index === 0;
      next.textContent = index === steps.length - 1 ? "Next task →" : "Next step →";
      dots.textContent = "";
      steps.forEach(function (_, j) {
        var d = document.createElement("button");
        d.type = "button";
        d.setAttribute("aria-label", "Step " + (j + 1));
        if (j === index) d.setAttribute("aria-current", "step");
        d.addEventListener("click", function () {
          show(task, j);
        });
        dots.appendChild(d);
      });
      if (live) live.textContent = task.textContent.trim() + ", step " + (index + 1) + ": " + s.title;
    }

    tasks.forEach(function (t) {
      t.addEventListener("click", function () {
        show(t, 0);
      });
    });
    prev.addEventListener("click", function () {
      show(current, index - 1);
    });
    next.addEventListener("click", function () {
      var n = stepsOf(current).length;
      if (index < n - 1) show(current, index + 1);
      else show(tasks[(tasks.indexOf(current) + 1) % tasks.length], 0);
    });
    root.addEventListener("keydown", function (e) {
      if (e.target.closest("input, textarea")) return;
      if (e.key === "ArrowRight" && e.target.closest("[data-stage]")) next.click();
      if (e.key === "ArrowLeft" && e.target.closest("[data-stage]") && !prev.disabled) prev.click();
    });
    show(tasks[0], 0);
  }
})();
