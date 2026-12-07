// @ts-check
"use strict";

/**
 * Jira wiki markup to markdown, for the common cases: headings (`h1.`), bold,
 * italic, `{{mono}}`, `{code}` and `{noformat}` blocks, `{quote}` and `bq.`,
 * lists (`*`, `#`, `-`, nested), links (`[text|url]`, `[url]`), mentions
 * (`[~name]`), images and attachments (shown by name), tables, `{color}` and
 * `{panel}` (dropped, their text kept). Anything else is left as it is.
 * @param {string | null | undefined} text @returns {string}
 */
function wikiToMarkdown(text) {
  if (!text) return "";
  /** Fenced blocks, put back at the end so nothing inside them is converted. @type {string[]} */
  const blocks = [];
  /** @param {string} language @param {string} body */
  const fence = (language, body) => {
    blocks.push("```" + language + "\n" + body.replace(/^\n+|\s+$/g, "") + "\n```");
    return `\n\u0000${blocks.length - 1}\u0000\n`;
  };
  const source = String(text)
    .replace(/[\u0000\u0001]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\{code(?::([^}]*))?\}([\s\S]*?)\{code\}/g, (_, args, body) => fence(language(args), body))
    .replace(/\{noformat(?::[^}]*)?\}([\s\S]*?)\{noformat\}/g, (_, body) => fence("", body));

  /** @type {{ kind: "text" | "block", text: string }[]} */
  const out = [];
  let quoted = false;
  let inTable = false;
  for (let line of source.split("\n")) {
    // {quote} and {panel} may share a line with text: take the markers out first.
    let marker = false;
    line = line.replace(/\{quote\}/g, () => {
      quoted = !quoted;
      marker = true;
      return "";
    });
    line = line.replace(/\{panel(?::([^}]*))?\}/g, (_, args) => {
      const title = /(?:^|\|)title=([^|]*)/.exec(args ?? "")?.[1];
      marker = true;
      return title ? `*${title.trim()}*` : "";
    });
    const prefix = quoted ? "> " : "";
    const table = /^\s*\|/.test(line);
    if (!table) inTable = false;

    let match;
    if (/^\u0000\d+\u0000$/.test(line)) {
      out.push({ kind: "block", text: line });
    } else if (line.trim() === "") {
      // A line that held only a marker ({quote}, {panel}) ends the paragraph.
      out.push({ kind: "block", text: quoted && !marker ? ">" : "" });
    } else if ((match = /^\s*h([1-6])\.\s*(.*)$/.exec(line))) {
      out.push({ kind: "block", text: `${prefix}${"#".repeat(Number(match[1]))} ${inline(match[2])}` });
    } else if ((match = /^\s*bq\.\s*(.*)$/.exec(line))) {
      out.push({ kind: "block", text: `> ${inline(match[1])}` });
    } else if (/^\s*-{4,}\s*$/.test(line)) {
      out.push({ kind: "block", text: `${prefix}---` });
    } else if ((match = /^\s*([*#]+|-)\s+(.*)$/.exec(line))) {
      const marker = match[1].endsWith("#") ? "1." : "-";
      out.push({ kind: "block", text: `${prefix}${"   ".repeat(match[1].length - 1)}${marker} ${inline(match[2])}` });
    } else if (table) {
      const header = /^\s*\|\|/.test(line);
      const cells = inline(line)
        .trim()
        .replace(/^\|+|\|+$/g, "")
        .split(header ? "||" : "|")
        .map((cell) => cell.trim());
      const row = `${prefix}| ${cells.join(" | ")} |`;
      const rule = `${prefix}|${" --- |".repeat(cells.length)}`;
      // Markdown needs a header row: a table without one gets an empty one.
      if (!inTable && !header) out.push({ kind: "block", text: `${prefix}|${" |".repeat(cells.length)}` }, { kind: "block", text: rule });
      out.push({ kind: "block", text: row });
      if (header) out.push({ kind: "block", text: rule });
      inTable = true;
    } else {
      out.push({ kind: "text", text: prefix + inline(line) });
    }
  }

  // A line break in Jira is a line break: markdown needs two spaces for one.
  const joined = out
    .map((line, i) => (line.kind === "text" && out[i + 1]?.kind === "text" ? `${line.text}  ` : line.text))
    .join("\n");
  return joined
    .replace(/\u0000(\d+)\u0000/g, (_, n) => blocks[Number(n)])
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** The language of a `{code}` block from its arguments (`java`, `title=A.java|language=java`). @param {string | undefined} args */
function language(args) {
  if (!args) return "";
  const parts = args.split("|").map((part) => part.trim());
  const named = parts.find((part) => part.startsWith("language="));
  const found = named ? named.slice("language=".length) : parts.find((part) => !part.includes("="));
  return /^[\w+#-]+$/.test(found ?? "") ? String(found).toLowerCase() : "";
}

/** The markup inside one line. @param {string} line */
function inline(line) {
  /** Finished pieces (code, links), kept away from the emphasis rules. @type {string[]} */
  const done = [];
  /** @param {string} markdown */
  const keep = (markdown) => {
    done.push(markdown);
    return `\u0001${done.length - 1}\u0001`;
  };
  return line
    .replace(/\{\{(.+?)\}\}/g, (_, code) => keep("`" + code + "`"))
    .replace(/\{color(?::[^}]*)?\}/g, "")
    .replace(/(^|\s)!([^\s!|]+\.[A-Za-z0-9]+)(?:\|[^!\n]*)?!/g, (_, before, name) =>
      before + keep(/^https?:\/\//.test(name) ? `![image](${name})` : `*${name}*`),
    )
    .replace(/\[\^([^\]\n]+)\]/g, (_, name) => keep(`*${name}*`))
    .replace(/\[~([^\]\n]+)\]/g, (_, name) => keep(`@${name}`))
    .replace(/\[([^\]|\n]+)\|([^\]|\s]+)(?:\|[^\]\n]*)?\]/g, (_, label, url) => keep(`[${label}](${url})`))
    .replace(/\[((?:https?:\/\/|mailto:)[^\]|\s]+)\]/g, (_, url) => keep(`<${url}>`))
    .replace(/(^|[\s(])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?=$|[\s.,;:!?)])/g, "$1**$2**")
    .replace(/(^|[\s(*])_([^_\s](?:[^_\n]*[^_\s])?)_(?=$|[\s.,;:!?)*])/g, "$1*$2*")
    .replace(/(^|\s)-([^-\s](?:[^-\n]*[^-\s])?)-(?=$|[\s.,;:!?)])/g, "$1~~$2~~")
    .replace(/\u0001(\d+)\u0001/g, (_, n) => done[Number(n)]);
}

module.exports = { wikiToMarkdown };
