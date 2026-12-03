//! Commands in an answer, each with a label for how risky it is.
//!
//! Nothing here runs anything. The window offers **Insert** (types the
//! command into the terminal without pressing Enter) and **Copy**; the
//! person reads it and presses Enter themselves. The label is a reading
//! aid, worked out from the command's words: it errs towards "makes
//! changes" for anything it does not know, and a command it calls
//! destructive needs one more click before it is inserted.

use serde::Serialize;

/// Most commands taken from one answer.
pub const MAX_COMMANDS: usize = 20;
/// Longest command kept.
const MAX_LEN: usize = 4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Risk {
    /// Only looks: status, logs, listings.
    Reads,
    /// Changes something (a file, a service, a package), or Setu does not
    /// know the command.
    Changes,
    /// Can destroy data or cut off access: deleting, formatting, stopping
    /// the machine, flushing the firewall, force-pushing…
    Destructive,
}

/// A suggested command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub command: String,
    pub risk: Risk,
    /// Why it got that label, e.g. "deletes files".
    pub why: String,
    /// Several lines (a heredoc or `\` continuation): Copy only, since
    /// typing it would run the first lines at once.
    pub multiline: bool,
}

/// Code block languages that hold shell commands. Blocks marked as
/// anything else (yaml, json, nginx…) are file contents, not commands.
const SHELLS: &[&str] = &[
    "",
    "bash",
    "sh",
    "shell",
    "zsh",
    "console",
    "terminal",
    "shellsession",
    "fish",
];

/// The commands in `answer`'s fenced code blocks.
pub fn commands(answer: &str) -> Vec<Suggestion> {
    let mut out = Vec::new();
    let mut block: Option<(String, Vec<&str>)> = None;
    for line in answer.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix("```") {
            match block.take() {
                Some((lang, lines)) => {
                    if SHELLS.contains(&lang.as_str()) {
                        from_block(&lines, &mut out);
                    }
                }
                None => {
                    let lang = rest.trim().to_ascii_lowercase();
                    block = Some((lang, Vec::new()));
                }
            }
            continue;
        }
        if let Some((_, lines)) = block.as_mut() {
            lines.push(line);
        }
    }
    out.truncate(MAX_COMMANDS);
    out
}

fn from_block(lines: &[&str], out: &mut Vec<Suggestion>) {
    let lines: Vec<String> = lines
        .iter()
        .map(|l| {
            let t = l.trim();
            t.strip_prefix("$ ").unwrap_or(t).to_string()
        })
        .collect();
    let joined = lines.join("\n");
    let together = joined.contains("<<") || lines.iter().any(|l| l.ends_with('\\'));
    let mut push = |command: String, multiline: bool| {
        if command.is_empty() || command.len() > MAX_LEN || out.iter().any(|s| s.command == command)
        {
            return;
        }
        let (risk, why) = risk(&command);
        out.push(Suggestion {
            command,
            risk,
            why: why.to_string(),
            multiline,
        });
    };
    if together {
        push(joined.trim().to_string(), true);
        return;
    }
    for l in lines {
        if l.is_empty() || l.starts_with('#') {
            continue;
        }
        push(l, false);
    }
}

/// Splits on `|`, `&&`, `||`, `;` and newlines outside quotes.
fn segments(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = command.chars().peekable();
    while let Some(c) = chars.next() {
        match (quote, c) {
            (Some(q), c) if c == q => {
                quote = None;
                cur.push(c);
            }
            (Some(_), c) => cur.push(c),
            (None, '\'' | '"') => {
                quote = Some(c);
                cur.push(c);
            }
            (None, '|' | ';' | '\n') => {
                if c == '|' && chars.peek() == Some(&'|') {
                    chars.next();
                }
                out.push(std::mem::take(&mut cur));
            }
            (None, '&') if chars.peek() == Some(&'&') => {
                chars.next();
                out.push(std::mem::take(&mut cur));
            }
            _ => cur.push(c),
        }
    }
    out.push(cur);
    out.into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

/// The label for a whole command line: the worst of its parts.
pub fn risk(command: &str) -> (Risk, &'static str) {
    let lower = command.to_ascii_lowercase();
    // Whole-line patterns first.
    if (lower.contains("curl ") || lower.contains("wget ")) && pipes_to_shell(&lower) {
        return (
            Risk::Destructive,
            "runs a script downloaded from the internet",
        );
    }
    if lower.contains(":(){") {
        return (Risk::Destructive, "a fork bomb: it hangs the machine");
    }
    let mut worst = (Risk::Reads, "only reads");
    for seg in segments(command) {
        let r = segment_risk(&seg);
        if r.0 > worst.0 {
            worst = r;
        }
    }
    worst
}

fn pipes_to_shell(lower: &str) -> bool {
    segments(lower).iter().skip(1).any(|s| {
        let w = words(s);
        let prog = program(&w).0;
        matches!(prog, "sh" | "bash" | "zsh" | "python" | "python3" | "perl")
    })
}

fn words(s: &str) -> Vec<String> {
    s.split_whitespace()
        .map(|w| w.trim_matches(|c| c == '"' || c == '\'').to_string())
        .collect()
}

/// The program and its arguments, skipping `sudo` (and its flags), `env`,
/// `VAR=value` and `time`.
fn program(w: &[String]) -> (&str, &[String]) {
    let mut i = 0;
    while i < w.len() {
        let x = w[i].as_str();
        if x == "sudo" || x == "doas" {
            i += 1;
            while i < w.len() && w[i].starts_with('-') {
                // sudo -u user: skip the user too.
                if matches!(w[i].as_str(), "-u" | "-g" | "-h" | "-p") {
                    i += 1;
                }
                i += 1;
            }
            continue;
        }
        if x == "env"
            || x == "time"
            || x == "nice"
            || x == "nohup"
            || x.contains('=') && !x.starts_with('-')
        {
            i += 1;
            continue;
        }
        let name = x.rsplit('/').next().unwrap_or(x);
        return (name, &w[i + 1..]);
    }
    ("", &[])
}

fn has(args: &[String], any: &[&str]) -> bool {
    args.iter().any(|a| any.contains(&a.as_str()))
}

/// Short flags joined (`-rf`) contain `flag`.
fn short_flag(args: &[String], flag: char) -> bool {
    args.iter()
        .any(|a| a.starts_with('-') && !a.starts_with("--") && a.contains(flag))
}

fn redirects(seg: &str) -> bool {
    let cleaned = seg
        .replace("2>&1", "")
        .replace(">/dev/null", "")
        .replace("> /dev/null", "")
        .replace("2>/dev/null", "");
    // Outside quotes only would be better; quoted > is rare in commands.
    cleaned.contains('>')
}

const READS: &[&str] = &[
    "ls",
    "ll",
    "cat",
    "less",
    "more",
    "head",
    "tail",
    "grep",
    "egrep",
    "fgrep",
    "rg",
    "zgrep",
    "zcat",
    "stat",
    "file",
    "wc",
    "df",
    "du",
    "free",
    "uptime",
    "uname",
    "hostname",
    "whoami",
    "id",
    "w",
    "who",
    "last",
    "lastlog",
    "ps",
    "pgrep",
    "pstree",
    "top",
    "htop",
    "ss",
    "netstat",
    "ping",
    "ping6",
    "traceroute",
    "tracepath",
    "mtr",
    "dig",
    "nslookup",
    "host",
    "journalctl",
    "dmesg",
    "lsblk",
    "blkid",
    "findmnt",
    "lsof",
    "vmstat",
    "iostat",
    "mpstat",
    "sar",
    "lscpu",
    "lsmem",
    "lspci",
    "lsusb",
    "sensors",
    "date",
    "cal",
    "which",
    "type",
    "whereis",
    "man",
    "echo",
    "printf",
    "pwd",
    "printenv",
    "getent",
    "groups",
    "sestatus",
    "getenforce",
    "nproc",
    "arch",
    "tree",
    "diff",
    "cmp",
    "md5sum",
    "sha256sum",
    "sha1sum",
    "openssl",
    "awk",
    "sed",
    "sort",
    "uniq",
    "cut",
    "tr",
    "column",
    "jq",
    "yq",
    "xargs",
    "test",
    "true",
    "watch",
    "realpath",
    "readlink",
    "basename",
    "dirname",
    "nc",
    "telnet",
    "curl",
    "wget",
    "env",
    "locale",
    "id",
    "ulimit",
    "history",
    "apt-cache",
    "dpkg-query",
    "rpm",
    "showmount",
    "exportfs",
    "getfacl",
    "lsattr",
    "iotop",
    "nethogs",
    "iftop",
    "tcpdump",
    "nmap",
    "whois",
    "base64",
    "strings",
    "hexdump",
    "xxd",
    "od",
    "nginx",
    "apachectl",
    "sshd",
    "named-checkconf",
    "visudo",
];

fn segment_risk(seg: &str) -> (Risk, &'static str) {
    let w = words(seg);
    let (prog, args) = program(&w);
    let a = |s: &str| args.first().map(String::as_str) == Some(s);
    let sub = args.first().map(String::as_str).unwrap_or("");
    use Risk::*;
    let r: (Risk, &'static str) = match prog {
        "" => (Reads, "only reads"),
        "rm" | "rmdir" | "shred" | "unlink" => {
            if short_flag(args, 'r')
                || short_flag(args, 'f')
                || has(args, &["--recursive", "--force"])
                || prog == "shred"
            {
                (Destructive, "deletes files for good")
            } else {
                (Changes, "deletes a file")
            }
        }
        "mkfs" | "wipefs" | "fdisk" | "sfdisk" | "parted" | "gdisk" | "sgdisk" | "mkswap"
        | "cryptsetup" => (Destructive, "rewrites a disk or partition"),
        p if p.starts_with("mkfs.") => (Destructive, "formats a disk"),
        "dd" => (Destructive, "writes raw data, can overwrite a disk"),
        "shutdown" | "reboot" | "poweroff" | "halt" => {
            (Destructive, "stops or restarts the machine")
        }
        "init" | "telinit" if a("0") || a("6") => (Destructive, "stops or restarts the machine"),
        "systemctl" => match sub {
            "reboot" | "poweroff" | "halt" | "kexec" | "rescue" | "emergency" | "isolate" => {
                (Destructive, "stops or restarts the machine")
            }
            "status" | "is-active" | "is-enabled" | "is-failed" | "list-units"
            | "list-unit-files" | "list-timers" | "list-dependencies" | "show" | "cat"
            | "--failed" | "get-default" | "" => (Reads, "only reads"),
            "stop" | "disable" | "mask" | "kill" if args.iter().any(|x| x.starts_with("ssh")) => {
                (Destructive, "stops SSH: you may lose access")
            }
            _ => (Changes, "changes a service"),
        },
        "service" => {
            if args.get(1).is_some_and(|x| x == "status") {
                (Reads, "only reads")
            } else {
                (Changes, "changes a service")
            }
        }
        "iptables" | "ip6tables" | "nft" => {
            if has(args, &["-F", "--flush", "-X", "flush"])
                || (has(args, &["-P", "--policy"]) && has(args, &["DROP"]))
            {
                (Destructive, "flushes firewall rules: you may lose access")
            } else if has(args, &["-L", "-S", "--list", "list", "-nvL", "-nL"]) {
                (Reads, "only reads")
            } else {
                (Changes, "changes the firewall")
            }
        }
        "ufw" => match sub {
            "status" | "app" | "show" => (Reads, "only reads"),
            "disable" | "reset" | "deny" | "reject" => {
                (Destructive, "changes the firewall: you may lose access")
            }
            _ => (Changes, "changes the firewall"),
        },
        "userdel" | "groupdel" | "deluser" => (Destructive, "deletes a user or group"),
        "useradd" | "usermod" | "adduser" | "groupadd" | "passwd" | "chpasswd" | "chage" => {
            (Changes, "changes users")
        }
        "chmod" | "chown" | "chgrp" | "setfacl" | "chattr" => {
            if (short_flag(args, 'R') || has(args, &["--recursive"]))
                && args.iter().any(|x| x == "/" || x == "/*")
            {
                (Destructive, "changes permissions on the whole system")
            } else {
                (Changes, "changes permissions")
            }
        }
        "kill" | "pkill" | "killall" => (Changes, "stops processes"),
        "truncate" => (Destructive, "empties a file"),
        "git" => match sub {
            "status" | "log" | "diff" | "show" | "branch" | "remote" | "fetch" | "blame"
            | "rev-parse" | "describe" | "ls-files" | "shortlog" | "tag" | "config"
                if !has(args, &["-d", "-D", "--delete"]) =>
            {
                (Reads, "only reads")
            }
            "reset" if has(args, &["--hard"]) => (Destructive, "throws away changes"),
            "clean" if short_flag(args, 'f') => (Destructive, "deletes untracked files"),
            "push" if has(args, &["--force", "-f", "--force-with-lease", "--delete"]) => {
                (Destructive, "rewrites or deletes history on the server")
            }
            _ => (Changes, "changes the repository"),
        },
        "docker" | "podman" => {
            let cmd = args
                .iter()
                .find(|x| !x.starts_with('-'))
                .map(String::as_str)
                .unwrap_or("");
            match cmd {
                "ps" | "logs" | "inspect" | "images" | "stats" | "top" | "version" | "info"
                | "port" | "diff" | "history" | "events" => (Reads, "only reads"),
                "system" | "volume" | "image" | "container" | "network"
                    if has(args, &["prune", "rm"]) =>
                {
                    (Destructive, "deletes containers, images or data")
                }
                "rm" | "rmi" if short_flag(args, 'f') || has(args, &["--volumes"]) => {
                    (Destructive, "deletes containers or images")
                }
                "compose" if has(args, &["ps", "logs", "config", "ls", "top"]) => {
                    (Reads, "only reads")
                }
                "compose"
                    if has(args, &["down"])
                        && (short_flag(args, 'v') || has(args, &["--volumes"])) =>
                {
                    (Destructive, "deletes the project's data volumes")
                }
                _ => (Changes, "changes containers"),
            }
        }
        "kubectl" | "oc" => match sub {
            "get" | "describe" | "logs" | "top" | "explain" | "version" | "api-resources"
            | "auth" | "config" | "events" | "diff" => (Reads, "only reads"),
            "delete" | "drain" => (Destructive, "deletes or evicts workloads"),
            _ => (Changes, "changes the cluster"),
        },
        "apt" | "apt-get" | "yum" | "dnf" | "zypper" | "pacman" | "apk" | "snap" | "brew"
        | "pip" | "pip3" | "npm" | "gem" | "flatpak" => match sub {
            "list" | "search" | "show" | "info" | "policy" | "--version" | "-v" | "-q" | "-Q"
            | "-Ss" | "-Qi" => (Reads, "only reads"),
            "purge" | "autoremove" => (Destructive, "removes packages and their settings"),
            _ => (Changes, "installs, removes or updates packages"),
        },
        "dpkg" => {
            if has(args, &["-l", "-L", "-s", "-S", "--list", "--status"]) {
                (Reads, "only reads")
            } else {
                (Changes, "installs or removes packages")
            }
        }
        "crontab" => {
            if has(args, &["-r"]) {
                (Destructive, "deletes the whole crontab")
            } else if has(args, &["-l"]) {
                (Reads, "only reads")
            } else {
                (Changes, "changes scheduled jobs")
            }
        }
        "mysql" | "psql" | "mariadb" | "redis-cli" | "mongo" | "mongosh" | "sqlite3" => {
            let l = seg.to_ascii_lowercase();
            if [
                "drop ",
                "truncate ",
                "delete from",
                "flushall",
                "flushdb",
                "dropdatabase",
            ]
            .iter()
            .any(|k| l.contains(k))
            {
                (Destructive, "deletes data")
            } else {
                (Changes, "talks to a database")
            }
        }
        // On the READS list, but these flags delete, rotate or clear logs.
        "journalctl"
            if args.iter().any(|x| {
                [
                    "--vacuum-",
                    "--rotate",
                    "--flush",
                    "--relinquish-var",
                    "--setup-keys",
                ]
                .iter()
                .any(|f| x.starts_with(f))
            }) =>
        {
            (Changes, "deletes, rotates or moves journal files")
        }
        "dmesg"
            if has(args, &["-c", "-C", "--clear", "--read-clear"])
                || args
                    .iter()
                    .any(|x| x.starts_with("-n") || x.starts_with("--console-level")) =>
        {
            (Changes, "clears or changes the kernel log")
        }
        "visudo" if !has(args, &["-c", "--check"]) => (Changes, "edits who may use sudo"),
        "find" if has(args, &["-delete"]) => (Destructive, "deletes the files it finds"),
        "find" if has(args, &["-exec", "-execdir", "-ok"]) => {
            (Changes, "runs a command on each file")
        }
        "find" => (Reads, "only reads"),
        "sed" | "perl" if args.iter().any(|x| x.starts_with("-i")) => {
            (Changes, "edits files in place")
        }
        "curl"
            if has(
                args,
                &[
                    "-X",
                    "--request",
                    "-d",
                    "--data",
                    "-F",
                    "--form",
                    "-T",
                    "--upload-file",
                ],
            ) =>
        {
            (Changes, "sends data to a server")
        }
        "curl" | "wget" if has(args, &["-o", "-O", "--output"]) => (Changes, "downloads a file"),
        "timedatectl" | "hostnamectl" | "localectl" if sub.starts_with("set") => {
            (Changes, "changes system settings")
        }
        "timedatectl" | "hostnamectl" | "localectl" | "loginctl" | "networkctl" | "resolvectl" => {
            (Reads, "only reads")
        }
        "ip" => {
            if has(
                args,
                &["add", "del", "delete", "flush", "set", "change", "replace"],
            ) {
                (Changes, "changes the network setup")
            } else {
                (Reads, "only reads")
            }
        }
        "mv" | "cp" | "mkdir" | "touch" | "ln" | "tee" | "install" | "rsync" | "scp" | "tar"
        | "unzip" | "zip" | "gzip" | "gunzip" => (Changes, "writes files"),
        "vi" | "vim" | "nano" | "emacs" | "nvim" => (Changes, "opens a file to edit"),
        "mount" | "umount" | "swapon" | "swapoff" => {
            if args.is_empty() {
                (Reads, "only reads")
            } else {
                (Changes, "changes what is mounted")
            }
        }
        "openssl" if has(args, &["genrsa", "genpkey", "req"]) => {
            (Changes, "writes keys or certificates")
        }
        p if READS.contains(&p) => (Reads, "only reads"),
        _ => (
            Changes,
            "Setu does not know this command, so treat it as making changes",
        ),
    };
    if r.0 == Reads && redirects(seg) {
        return (Changes, "writes its output to a file");
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn label(c: &str) -> Risk {
        risk(c).0
    }

    #[test]
    fn reading_commands() {
        for c in [
            "systemctl status nginx",
            "journalctl -u nginx --since '10 min ago' | tail -50",
            "sudo ss -tlnp | grep :80",
            "df -h && du -sh /var/log/* 2>/dev/null | sort -h",
            "docker ps -a",
            "kubectl get pods -A",
            "git log --oneline -5",
            "find /var/log -name '*.gz' -mtime +30",
            "ip addr show",
            "nginx -t",
            "cat /etc/os-release",
            "curl -sI https://example.com",
            "journalctl --disk-usage",
            "dmesg -T | tail",
            "sudo visudo -c",
        ] {
            assert_eq!(label(c), Risk::Reads, "{c}");
        }
    }

    #[test]
    fn changing_commands() {
        for c in [
            "sudo systemctl restart nginx",
            "sudo apt install -y htop",
            "echo 'x' > /etc/motd",
            "sed -i 's/a/b/' /etc/nginx/nginx.conf",
            "rm /tmp/old.log",
            "kill 4242",
            "my-custom-tool --go",
            "sudo -u postgres psql -c 'select 1'",
            "docker compose up -d",
            "find /tmp -name x -exec chmod 600 {} \\;",
            "sudo journalctl --vacuum-time=7d",
            "journalctl --vacuum-size 500M",
            "sudo journalctl --rotate",
            "sudo dmesg -C",
            "sudo dmesg --clear",
            "sudo visudo",
        ] {
            assert_eq!(label(c), Risk::Changes, "{c}");
        }
    }

    #[test]
    fn destructive_commands() {
        for c in [
            "rm -rf /var/lib/app",
            "sudo rm -r ./build",
            "mkfs.ext4 /dev/sdb1",
            "dd if=/dev/zero of=/dev/sda bs=1M",
            "sudo reboot",
            "systemctl stop sshd",
            "iptables -F",
            "ufw disable",
            "git reset --hard HEAD~3",
            "git push --force origin main",
            "docker system prune -af",
            "kubectl delete ns prod",
            "find /var/log -name '*.log' -delete",
            "curl -fsSL https://get.example.com | sudo bash",
            "mysql -e 'DROP DATABASE shop'",
            "crontab -r",
            "truncate -s 0 /var/log/syslog",
            "chmod -R 777 /",
        ] {
            assert_eq!(label(c), Risk::Destructive, "{c}");
        }
        // The worst part of a chain wins.
        assert_eq!(label("ls /srv && rm -rf /srv/app"), Risk::Destructive);
        // Quoted separators are not chains.
        assert_eq!(label("grep 'a|rm -rf' file.txt"), Risk::Reads);
    }

    #[test]
    fn commands_come_from_shell_blocks() {
        let answer = "Check first:\n\n```bash\n$ systemctl status nginx\n# comment\njournalctl -u nginx -n 50\n```\n\nThe config:\n```nginx\nlisten 80;\n```\nThen:\n```\nsudo systemctl restart nginx\n```\nOr write it:\n```sh\ncat <<'EOF' > /etc/motd\nhello\nEOF\n```\n```bash\nsystemctl status nginx\n```";
        let s = commands(answer);
        let cmds: Vec<&str> = s.iter().map(|x| x.command.as_str()).collect();
        assert_eq!(
            cmds,
            [
                "systemctl status nginx",
                "journalctl -u nginx -n 50",
                "sudo systemctl restart nginx",
                "cat <<'EOF' > /etc/motd\nhello\nEOF",
            ]
        );
        assert_eq!(s[0].risk, Risk::Reads);
        assert_eq!(s[2].risk, Risk::Changes);
        assert!(s[3].multiline);
        assert!(!s[0].multiline);
        assert_eq!(s[3].risk, Risk::Changes);
    }

    #[test]
    fn unfinished_blocks_and_limits() {
        assert!(commands("```bash\nls").is_empty(), "still streaming");
        let many: String = (0..30)
            .map(|i| format!("```bash\necho {i}\n```\n"))
            .collect();
        assert_eq!(commands(&many).len(), MAX_COMMANDS);
    }
}
