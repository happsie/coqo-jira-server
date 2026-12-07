// @ts-check
// Coqo mod: issues from a Jira Server / Data Center instance.
// Node 18 or newer, no dependencies.
"use strict";

const readline = require("node:readline");
const { wikiToMarkdown } = require("./wiki.js");

// ---- Plumbing (Coqo's starter.js, unchanged) ----------------------------------

/** stdout is the protocol: nothing else may be written to it. */
function send(message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

/** @param {string} method @param {unknown} params */
function notify(method, params) {
  send({ method, params });
}

/**
 * Never log settings or anything built from them: secrets arrive there.
 * @param {"error" | "warn" | "info" | "debug"} level @param {string} message
 */
function log(level, message) {
  notify("log", { level, message });
}

/** Requests Coqo sends, by method: return the result, or throw. @type {Record<string, (params: any) => any>} */
const requests = {
  shutdown: () => ({}),
};

/** Notifications Coqo sends, by method. @type {Record<string, (params: any) => void>} */
const notifications = {};

/** @param {any} message */
async function receive(message) {
  if (message.method === undefined) return; // the mod calls none of Coqo's methods
  if (message.id === undefined) {
    notifications[message.method]?.(message.params);
    return;
  }
  const handler = requests[message.method];
  if (!handler) {
    send({ id: message.id, error: { code: -32601, message: `${message.method} isn't handled` } });
    return;
  }
  try {
    let result = handler(message.params);
    if (result instanceof Promise) result = await result;
    send({ id: message.id, result: result ?? {} });
  } catch (e) {
    const error = /** @type {Error} */ (e);
    log("error", `${message.method}: ${error.stack ?? error.message}`);
    send({ id: message.id, error: { code: -32603, message: error.message } });
  }
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    log("warn", "A line that isn't JSON");
    return;
  }
  receive(message).catch((e) => log("error", String(e?.stack ?? e)));
});
lines.on("close", () => process.exit(0));
process.on("unhandledRejection", (e) => log("error", `Unhandled: ${/** @type {any} */ (e)?.stack ?? e}`));

// ---- State --------------------------------------------------------------------

/** @type {Record<string, any>} */
let settings = {};
/** @type {string[]} */
let missing = [];
/** The pane's issues. One list for every workspace: it is the user's, not the workspace's. */
let issues = /** @type {any[] | null} */ (null);
/** How many issues the JQL matches in all. */
let total = 0;
let error = /** @type {string | null} */ (null);
let loading = false;
/** What the user searched for in the pane; "" shows the JQL setting's issues. */
let search = "";
/** Issues opened in a tab, by key: the issue, or `{ error }`. @type {Map<string, any>} */
const details = new Map();
/** Open views: instance → view/open params. @type {Map<number, any>} */
const views = new Map();

// ---- Coqo's messages ----------------------------------------------------------

/** Settings changes bump it, so an answer from the old server or token is dropped. */
let epoch = 0;

/** @param {{ settings?: Record<string, any>, missing?: string[] }} params */
function readSettings(params) {
  settings = params.settings ?? {};
  missing = params.missing ?? [];
}

/** Run something async in the background; a failure goes to the log. @param {Promise<unknown>} work */
function background(work) {
  work.catch((e) => log("error", String(e?.message ?? e)));
}

requests.initialize = (params) => {
  readSettings(params);
  setImmediate(() => background(load()));
  return { api: 1 };
};

notifications["settings/changed"] = (params) => {
  readSettings(params);
  epoch++;
  issues = null;
  total = 0;
  error = null;
  details.clear();
  background(load());
  for (const view of views.values()) {
    if (view.view === "issue") background(loadIssue(view.params?.key));
  }
};

notifications["view/open"] = (params) => {
  views.set(params.instance, params);
  render(params.instance);
  if (params.view === "issue") background(loadIssue(params.params?.key));
};

notifications["view/close"] = (params) => {
  views.delete(params.instance);
};

requests["command/run"] = async (params) => {
  if (params.command === "refresh") background(load());
  return {};
};

requests["view/event"] = async (params) => {
  if (params.id === "search" || params.id === "search-go") {
    const text = String((params.id === "search" ? params.value : params.values?.search) ?? "").trim();
    if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(text)) {
      return { action: { type: "open_tab", tab: "issue", params: { key: text.toUpperCase() } } };
    }
    if (text !== search) {
      search = text;
      issues = null;
      error = null;
      background(load());
    }
  } else if (params.id === "search-clear") {
    search = "";
    issues = null;
    error = null;
    background(load());
  } else if (params.id === "refresh") {
    background(load());
  } else if (params.id === "reload") {
    const key = views.get(params.instance)?.params?.key;
    if (key) {
      details.delete(key);
      renderAll();
      background(loadIssue(key));
    }
  }
  return {};
};

// ---- Jira ---------------------------------------------------------------------

/** The address without a trailing slash, so a context path (`/jira`) is kept. */
function base() {
  return String(settings.host ?? "").replace(/\/+$/, "");
}

/** `Bearer <token>` for a PAT, or `Basic <base64 username:token>` when a username is set. */
function authorization() {
  if (settings.username) {
    return `Basic ${Buffer.from(`${settings.username}:${settings.token}`, "utf8").toString("base64")}`;
  }
  return `Bearer ${settings.token}`;
}

/**
 * GET a path of Jira's REST API (`/rest/api/2/...`). The error it throws is for
 * the user and never holds the token or the URL.
 * @param {string} path @returns {Promise<any>}
 */
async function jira(path) {
  let response;
  try {
    response = await fetch(base() + path, {
      headers: { Authorization: authorization(), Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    const failure = /** @type {any} */ (e);
    if (failure?.name === "TimeoutError") throw new Error("Jira didn't answer in 15 seconds");
    const code = failure?.cause?.code;
    throw new Error(typeof code === "string" ? `Can't reach Jira (${code})` : "Can't reach Jira");
  }
  if (response.status === 401) {
    throw new Error(settings.username ? "Jira refused the username or password" : "Jira refused the token");
  }
  if (response.status === 403) throw new Error("Jira denied access");
  if (response.status === 404) throw new Error("Not found in Jira");
  if (response.status === 400) {
    // A bad JQL: Jira says what is wrong with it.
    const problem = await response.json().catch(() => null);
    const messages = [...(problem?.errorMessages ?? []), ...Object.values(problem?.errors ?? {})].filter(
      (message) => typeof message === "string",
    );
    throw new Error(messages.length > 0 ? messages.join(" ").slice(0, 500) : "Jira didn't accept the request");
  }
  if (!response.ok) throw new Error(`Jira answered ${response.status}`);
  try {
    return await response.json();
  } catch {
    // A login page from a proxy or single sign-on in front of Jira.
    throw new Error("Jira didn't answer with JSON. Check the address.");
  }
}

/** The JQL load() runs: the setting's, or a text search while the user searches. */
function jql() {
  const setting = String(settings.jql ?? "").trim();
  if (!search) return setting;
  // The search narrows the setting's issues and keeps its order.
  const order = /\border\s+by\b[\s\S]*$/i.exec(setting);
  const where = (order ? setting.slice(0, order.index) : setting).trim();
  const text = `text ~ "${search.replace(/[\\"]/g, "\\$&")}"`;
  return `${where ? `(${where}) AND ${text}` : text} ${order ? order[0] : "ORDER BY updated DESC"}`;
}

/** The last load() started: an older one's answer is dropped. */
let loads = 0;

/** Read the pane's issues with the JQL setting, then render every view. */
async function load() {
  if (missing.length > 0) return renderAll();
  const mine = ++loads;
  const started = epoch;
  loading = true;
  renderAll();
  /** @type {any} */
  let found = null;
  /** @type {string | null} */
  let failed = null;
  try {
    const query = new URLSearchParams({
      jql: jql(),
      maxResults: String(settings.max_results ?? 50),
      fields: "summary,status,priority,issuetype,assignee,updated",
    });
    found = await jira(`/rest/api/2/search?${query}`);
  } catch (e) {
    failed = /** @type {Error} */ (e).message;
  }
  if (mine !== loads || started !== epoch) return;
  loading = false;
  error = failed;
  if (found) {
    issues = Array.isArray(found.issues) ? found.issues : [];
    total = typeof found.total === "number" ? found.total : issues.length;
  }
  renderAll();
}

/** Issues being read for a tab. @type {Set<string>} */
const reading = new Set();

/** Read one issue for its tab, then render. @param {string | undefined} key */
async function loadIssue(key) {
  if (!key || details.has(key) || reading.has(key) || missing.length > 0) return;
  const started = epoch;
  reading.add(key);
  /** @type {any} */
  let issue;
  try {
    const fields = "summary,status,priority,issuetype,assignee,reporter,labels,created,updated,description,comment";
    issue = await jira(`/rest/api/2/issue/${encodeURIComponent(key)}?fields=${fields}`);
  } catch (e) {
    issue = { error: /** @type {Error} */ (e).message };
  }
  reading.delete(key);
  if (started !== epoch) return background(loadIssue(key));
  details.set(key, issue);
  renderAll();
}

// ---- Views --------------------------------------------------------------------

function renderAll() {
  for (const instance of views.keys()) render(instance);
}

/** @param {number} instance */
function render(instance) {
  const view = views.get(instance);
  if (!view) return;
  if (view.view === "issues") {
    notify("view/render", { instance, tree: missing.length > 0 ? setup() : pane() });
  } else {
    const key = typeof view.params?.key === "string" ? view.params.key : undefined;
    notify("view/render", { instance, tree: missing.length > 0 ? setup() : tab(key), title: key ?? "Issue" });
  }
}

/** The state while the address or the token is missing: a button to the mod's settings. */
function setup() {
  return {
    type: "empty",
    icon: "settings",
    title: "Set up Jira",
    text: "Add your Jira address and a personal access token.",
    action: { type: "button", id: "setup", label: "Open settings", style: "primary", action: { type: "open_settings" } },
  };
}

/** The pane: the search field above the issues. */
function pane() {
  const field = [
    { type: "input", id: "search", value: search, placeholder: "Search issues or enter a key" },
    { type: "button", id: "search-go", label: "Search", icon: "search" },
  ];
  if (search) field.push({ type: "button", id: "search-clear", label: "Clear", icon: "x" });
  return {
    type: "stack",
    children: [{ type: "stack", direction: "horizontal", gap: "small", children: field }, list()],
  };
}

/** The issues as one-line rows that open their tab, or the error or loading state. */
function list() {
  if (error) {
    return {
      type: "stack",
      children: [
        {
          type: "empty",
          icon: "circle-alert",
          title: "Can't load issues",
          text: error,
          action: { type: "button", id: "refresh", label: "Try again", icon: "refresh-cw" },
        },
        { type: "button", id: "settings", label: "Open settings", icon: "settings", action: { type: "open_settings" } },
      ],
    };
  }
  if (!issues) return { type: "progress", label: "Loading issues" };
  const rows = issues.map((issue) => {
    const fields = issue.fields ?? {};
    const about = [issue.key, fields.issuetype?.name, fields.status?.name, fields.priority?.name, fields.assignee?.displayName];
    return {
      type: "row",
      key: issue.key,
      title: fields.summary ?? issue.key,
      detail: issue.key,
      description: about.filter(Boolean).join(" · "),
      badges: fields.status?.name ? [{ text: fields.status.name, tone: statusTone(fields.status) }] : [],
      onClick: { type: "open_tab", tab: "issue", params: { key: issue.key } },
    };
  });
  const count =
    total > rows.length ? `${rows.length} of ${plural(total, "issue", "issues")}` : plural(rows.length, "issue", "issues");
  return {
    type: "section",
    title: count,
    actions: [{ type: "button", id: "refresh", label: "Refresh", icon: "refresh-cw", disabled: loading }],
    children: [{ type: "list", empty: search ? `No issues match "${search}"` : "No issues match the JQL", children: rows }],
  };
}

/** The most comments a tab draws: the newest ones. */
const MAX_COMMENTS = 50;

/** The tab of one issue. @param {string | undefined} key */
function tab(key) {
  if (!key) return { type: "empty", icon: "file-text", title: "No issue", text: "Open one from the Jira pane." };
  const issue = details.get(key);
  if (!issue) return { type: "progress", label: `Loading ${key}` };
  if (issue.error) {
    return {
      type: "empty",
      icon: "circle-alert",
      title: `Can't load ${key}`,
      text: issue.error,
      action: { type: "button", id: "reload", label: "Try again", icon: "refresh-cw" },
    };
  }
  const fields = issue.fields ?? {};
  const badges = [];
  if (fields.status?.name) badges.push({ type: "badge", text: fields.status.name, tone: statusTone(fields.status) });
  if (fields.issuetype?.name) badges.push({ type: "badge", text: fields.issuetype.name });
  if (fields.priority?.name) badges.push({ type: "badge", text: fields.priority.name, tone: "muted" });
  const facts = [
    `Assignee: ${fields.assignee?.displayName ?? "Unassigned"}`,
    fields.reporter?.displayName && `Reporter: ${fields.reporter.displayName}`,
    fields.created && `Created ${when(fields.created)}`,
    fields.updated && `Updated ${when(fields.updated)}`,
    fields.labels?.length > 0 && `Labels: ${fields.labels.join(", ")}`,
  ];
  const all = Array.isArray(fields.comment?.comments) ? fields.comment.comments : [];
  const comments = all.slice(-MAX_COMMENTS);
  const description = wikiToMarkdown(fields.description);
  return {
    type: "stack",
    children: [
      { type: "heading", level: 1, text: `${key} ${fields.summary ?? ""}`.trim() },
      { type: "stack", direction: "horizontal", gap: "small", children: badges },
      { type: "text", tone: "muted", text: facts.filter(Boolean).join(" · ") },
      {
        type: "stack",
        direction: "horizontal",
        gap: "small",
        children: [
          {
            type: "button",
            id: "browse",
            label: "Open in Jira",
            icon: "globe",
            action: { type: "open_url", url: `${base()}/browse/${encodeURIComponent(key)}` },
          },
          { type: "button", id: "reload", label: "Reload", icon: "refresh-cw" },
        ],
      },
      {
        type: "section",
        title: "Description",
        children: [description ? { type: "markdown", text: description } : { type: "text", tone: "muted", text: "No description" }],
      },
      {
        type: "section",
        title: `Comments · ${all.length}`,
        children:
          all.length === 0
            ? [{ type: "text", tone: "muted", text: "No comments" }]
            : [
                ...(all.length > comments.length
                  ? [{ type: "text", tone: "muted", text: `Showing the newest ${comments.length} of ${all.length} comments` }]
                  : []),
                ...comments.flatMap((comment) => [
                  {
                    type: "text",
                    tone: "muted",
                    text: [comment.author?.displayName ?? "Unknown", comment.created && when(comment.created)].filter(Boolean).join(" · "),
                  },
                  { type: "markdown", text: wikiToMarkdown(comment.body) || "_Empty comment_" },
                ]),
              ],
      },
    ],
  };
}

/** The tone of a status from its category: new → muted, indeterminate → info, done → ok. @param {any} status */
function statusTone(status) {
  switch (status?.statusCategory?.key) {
    case "new":
      return "muted";
    case "indeterminate":
      return "info";
    case "done":
      return "ok";
    default:
      return "default";
  }
}

/** A Jira timestamp (`2024-05-01T10:22:33.000+0200`) as a short local date and time. @param {string} stamp */
function when(stamp) {
  const date = new Date(String(stamp).replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (Number.isNaN(date.getTime())) return String(stamp);
  return date.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** "1 issue", "3 issues". @param {number} n @param {string} one @param {string} many */
function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}
