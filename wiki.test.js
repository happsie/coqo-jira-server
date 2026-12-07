// @ts-check
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { wikiToMarkdown } = require("./wiki.js");

test("headings, emphasis and monospace", () => {
  assert.equal(wikiToMarkdown("h2. Steps"), "## Steps");
  assert.equal(wikiToMarkdown("a *bold* word"), "a **bold** word");
  assert.equal(wikiToMarkdown("an _italic_ word"), "an *italic* word");
  assert.equal(wikiToMarkdown("a -struck- word"), "a ~~struck~~ word");
  assert.equal(wikiToMarkdown("run {{npm_run_build}} now"), "run `npm_run_build` now");
  assert.equal(wikiToMarkdown("{color:red}red{color} text"), "red text");
  // Not markup: a snake_case name, a multiplication, a hyphenated word.
  assert.equal(wikiToMarkdown("set max_results_count to 2 * 3 * 4"), "set max_results_count to 2 * 3 * 4");
  assert.equal(wikiToMarkdown("a well-known on-prem server"), "a well-known on-prem server");
});

test("code and noformat blocks are fenced and left untouched inside", () => {
  assert.equal(
    wikiToMarkdown("Before\n{code:java}\nint *a* = _b_;\n# not a list\n{code}\nAfter"),
    "Before\n\n```java\nint *a* = _b_;\n# not a list\n```\n\nAfter",
  );
  assert.equal(wikiToMarkdown("{code:title=A.java|language=Java}x{code}"), "```java\nx\n```");
  assert.equal(wikiToMarkdown("{noformat}\nh1. raw\n{noformat}"), "```\nh1. raw\n```");
});

test("lists, nested and numbered", () => {
  assert.equal(wikiToMarkdown("* one\n** two\n* three"), "- one\n   - two\n- three");
  assert.equal(wikiToMarkdown("# first\n## inner\n# second"), "1. first\n   1. inner\n1. second");
  assert.equal(wikiToMarkdown("- a\n- b"), "- a\n- b");
  assert.equal(wikiToMarkdown("----"), "---");
});

test("links, mentions, images and quotes", () => {
  assert.equal(wikiToMarkdown("see [the docs|https://example.com/a_b_c]"), "see [the docs](https://example.com/a_b_c)");
  assert.equal(wikiToMarkdown("see [https://example.com]"), "see <https://example.com>");
  assert.equal(wikiToMarkdown("ask [~jdoe] about [^log.txt]"), "ask @jdoe about *log.txt*");
  assert.equal(wikiToMarkdown("look: !screen_shot.png|thumbnail!"), "look: *screen_shot.png*");
  assert.equal(wikiToMarkdown("bq. said so"), "> said so");
  assert.equal(wikiToMarkdown("{panel:title=Note}\ninside\n{panel}"), "**Note**  \ninside");
  assert.equal(wikiToMarkdown("{quote}\nline one\nline two\n{quote}\nafter"), "> line one  \n> line two\n\nafter");
});

test("tables", () => {
  assert.equal(wikiToMarkdown("||a||b||\n|1|2|"), "| a | b |\n| --- | --- |\n| 1 | 2 |");
  assert.equal(wikiToMarkdown("|1|[x|https://example.com]|"), "| | |\n| --- | --- |\n| 1 | [x](https://example.com) |");
});

test("empty and plain text", () => {
  assert.equal(wikiToMarkdown(null), "");
  assert.equal(wikiToMarkdown(undefined), "");
  assert.equal(wikiToMarkdown("Just text."), "Just text.");
  assert.equal(wikiToMarkdown("one\ntwo\n\nthree"), "one  \ntwo\n\nthree");
});
