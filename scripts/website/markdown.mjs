// A small Markdown renderer for the website's docs pages. No dependencies.
//
// It covers what docs/ uses: headings (with GitHub-style ids), paragraphs,
// **bold**, *italic*, `code`, links, images, tables, nested lists, fenced code
// blocks and block quotes. Raw HTML in the Markdown is NOT passed through:
// every character of text is escaped, so a page can never carry a <script>
// or an inline style (the site's Content-Security-Policy blocks both).
//
// renderMarkdown(source, { link, image }) returns { html, title, headings }.
// `link(href)` and `image(src)` rewrite targets (for example a .md link to
// the matching .html page); both default to leaving the target as it is.

export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// The text a reader sees, without Markdown marks (for slugs and the index).
export function plainText(md) {
  return String(md)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

// GitHub's heading ids: lower case, punctuation dropped, spaces to dashes.
// Links between the docs use these ids, so they must match GitHub's.
export function slugify(text) {
  return plainText(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

// Only these link targets are allowed; anything else (javascript:, data:)
// is dropped and the link text kept.
function safeUrl(url) {
  const u = url.trim();
  if (/^(https?:|mailto:)/i.test(u)) return u;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("//")) return null;
  return u;
}

function inline(md, opts) {
  const codes = [];
  // Code spans first, so nothing inside them is treated as Markdown.
  let s = md.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  s = escapeHtml(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (all, alt, src) => {
    const url = safeUrl(opts.image(unescape(src)));
    if (url === null) return alt;
    return `<img src="${escapeHtml(url)}" alt="${alt}" loading="lazy">`;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, text, href) => {
    const url = safeUrl(opts.link(unescape(href)));
    if (url === null) return text;
    const ext = /^https?:/i.test(url) ? ' rel="noopener"' : "";
    return `<a href="${escapeHtml(url)}"${ext}>${text}</a>`;
  });
  // Bold may hold italics: **Check *host***.
  s = s.replace(/\*\*((?:[^*]|\*[^*]+\*)+?)\*\*(?!\*)/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

// Undo escapeHtml for a URL taken from escaped text (it is escaped again
// when written into the attribute).
function unescape(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const FENCE = /^(\s*)(```+|~~~+)\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

function splitRow(line) {
  let l = line.trim();
  if (l.startsWith("|")) l = l.slice(1);
  if (l.endsWith("|") && !l.endsWith("\\|")) l = l.slice(0, -1);
  const cells = [];
  let cur = "";
  let code = false;
  for (let i = 0; i < l.length; i++) {
    const c = l[i];
    if (c === "`") code = !code;
    if (c === "\\" && l[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (c === "|" && !code) {
      cells.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function isBlockStart(line) {
  return FENCE.test(line) || HEADING.test(line) || /^\s*>/.test(line) || LIST.test(line);
}

function indentOf(line) {
  return line.match(/^ */)[0].length;
}

function blocks(lines, opts, ctx) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    let m = line.match(FENCE);
    if (m) {
      const pad = m[1].length;
      const close = m[2][0];
      const lang = m[3];
      const body = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${close === "`" ? "`" : "~"}{${m[2].length},}\\s*$`).test(lines[i])) {
        body.push(lines[i].slice(Math.min(pad, indentOf(lines[i]))));
        i++;
      }
      i++; // the closing fence
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      const label = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
      out.push(`<pre${label}><code${cls}>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }

    m = line.match(HEADING);
    if (m) {
      const level = m[1].length;
      const text = m[2];
      let id = slugify(text);
      const seen = ctx.ids.get(id) ?? 0;
      ctx.ids.set(id, seen + 1);
      if (seen) id = `${id}-${seen}`;
      if (level === 1 && ctx.title === null) {
        ctx.title = plainText(text);
        ctx.titleHtml = inline(text, opts);
      } else {
        ctx.headings.push({ level, text: plainText(text), id });
      }
      const anchor = level > 1 ? `<a class="anchor" href="#${id}" aria-label="Link to this section"></a>` : "";
      out.push(`<h${level} id="${id}">${inline(text, opts)}${anchor}</h${level}>`);
      i++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${blocks(body, opts, ctx)}</blockquote>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((c) =>
        c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "",
      );
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const cell = (tag, text, n) => {
        const a = aligns[n] ? ` class="al-${aligns[n]}"` : "";
        return `<${tag}${a}>${inline(text ?? "", opts)}</${tag}>`;
      };
      const empty = head.every((h) => !h);
      const thead = empty ? "" : `<thead><tr>${head.map((h, n) => cell("th", h, n)).join("")}</tr></thead>`;
      const tbody = rows.map((r) => `<tr>${head.map((_, n) => cell("td", r[n], n)).join("")}</tr>`).join("");
      out.push(`<div class="table-wrap"><table>${thead}<tbody>${tbody}</tbody></table></div>`);
      continue;
    }

    m = line.match(LIST);
    if (m) {
      const [html, next] = list(lines, i, opts, ctx);
      out.push(html);
      i = next;
      continue;
    }

    // A paragraph runs to the next blank line or block.
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      if (lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) break;
      para.push(lines[i].trim());
      i++;
    }
    const text = para.join(" ");
    if (/^!\[[^\]]*\]\([^)\s]+\)$/.test(text)) {
      out.push(`<figure>${inline(text, opts)}</figure>`);
    } else {
      out.push(`<p>${inline(text, opts)}</p>`);
    }
  }
  return out.join("\n");
}

function list(lines, start, opts, ctx) {
  const first = lines[start].match(LIST);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const sameList = (l) => {
    const m = l === undefined ? null : l.match(LIST);
    return !!m && m[1].length === base && /\d/.test(m[2]) === ordered;
  };
  const items = [];
  let i = start;
  let loose = false;
  while (i < lines.length) {
    const m = lines[i].match(LIST);
    if (!m || m[1].length !== base || /\d/.test(m[2]) !== ordered) break;
    const contentIndent = m[1].length + m[2].length + 1;
    const body = [m[3]];
    i++;
    while (i < lines.length) {
      const l = lines[i];
      if (!l.trim()) {
        // A blank line ends the list unless the next line is still inside it.
        const n = lines[i + 1];
        if (n !== undefined && n.trim() && indentOf(n) >= contentIndent) {
          body.push("");
          i++;
          continue;
        }
        if (sameList(n)) loose = true;
        break;
      }
      if (indentOf(l) >= contentIndent || (indentOf(l) > base && LIST.test(l))) {
        body.push(l.slice(Math.min(contentIndent, indentOf(l))));
        i++;
        continue;
      }
      if (indentOf(l) <= base && (LIST.test(l) || isBlockStart(l))) break;
      body.push(l.trim()); // a lazy continuation line
      i++;
    }
    items.push(body);
    if (i < lines.length && !lines[i].trim()) {
      const n = lines[i + 1];
      if (sameList(n)) i++;
    }
  }
  const lis = items.map((body) => {
    const html = blocks(body, opts, ctx);
    // A tight item is a single paragraph: drop its <p> wrapper.
    const tight = !loose && /^<p>/.test(html) ? html.replace(/^<p>([\s\S]*?)<\/p>\n?/, "$1") : html;
    return `<li>${tight}</li>`;
  });
  const tag = ordered ? "ol" : "ul";
  const startAt = ordered && parseInt(first[2], 10) !== 1 ? ` start="${parseInt(first[2], 10)}"` : "";
  return [`<${tag}${startAt}>${lis.join("")}</${tag}>`, i];
}

export function renderMarkdown(source, options = {}) {
  const opts = {
    link: options.link ?? ((h) => h),
    image: options.image ?? ((s) => s),
  };
  const ctx = { ids: new Map(), headings: [], title: null, titleHtml: null };
  const lines = String(source).replace(/\r\n?/g, "\n").split("\n");
  const html = blocks(lines, opts, ctx);
  return { html, title: ctx.title, titleHtml: ctx.titleHtml, headings: ctx.headings };
}
