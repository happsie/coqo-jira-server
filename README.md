# coqo-jira-server

A [Coqo](https://github.com/happsie/coqo) mod that lists issues from a Jira Server or Data Center instance in the side menu and opens each one in a tab.

- A **Jira** pane lists the issues matched by a JQL query you set.
- A search field in the pane finds issues by text, or opens one directly when you enter its key (`ABC-123`).
- Clicking an issue opens it in a tab with its status, type, priority, people, description and comments.
- **Jira: Refresh issues** in the command palette reads the list again.

It is read-only: it never changes anything in Jira.

## Requirements

- Node 18 or newer on your `PATH`. The mod has no dependencies.
- Jira Server or Data Center, reachable from your machine. Personal access tokens need Jira 8.14 or newer. On an older server, use your username and password instead.

Jira Cloud isn't the target. It uses a different API version and auth.

## Install

In Coqo: Settings → Mods → **Install mod**, enter `happsie/coqo-jira-server`, read what it asks for and turn it on. Then open **Settings** in the card's `⋯` menu.

## Settings

| Setting | What it is |
|---|---|
| Jira address | The base URL, for example `https://jira.example.com`. Include the context path if your server has one (`https://example.com/jira`). |
| Personal access token | A PAT, sent as `Authorization: Bearer`. Coqo keeps it in your keychain. |
| Username (basic auth) | Leave empty to use a PAT. If you set it, the mod signs in with basic auth and the token field is your password. |
| JQL | Which issues the pane lists. Default: `assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC`. |
| Issues to show | The most issues the pane lists, 1 to 200. Default 50. |

### Creating a personal access token

In Jira, click your avatar → **Profile** → **Personal Access Tokens** → **Create token**. Copy the token into the mod's settings. The token can do whatever your user can, so give it an expiry.

## What it reaches

Only the address you set, with two `GET` requests:

- `/rest/api/2/search` for the pane
- `/rest/api/2/issue/<key>` for a tab

It asks Coqo for no permissions and reads nothing in your workspace.

## Good to know

- Descriptions and comments are Jira wiki markup, converted to markdown. Common markup is covered (headings, lists, code, links, tables, quotes). Unusual macros show as plain text.
- Images and attachments show by name only. Use **Open in Jira** to see them.
- A tab shows the newest 50 comments.
- If your server uses a certificate from a private CA, Node has to trust it: set `NODE_EXTRA_CA_CERTS` in your shell profile. Coqo passes it on to the mod.
- An `http://` address works, but then the token is sent unencrypted. Prefer `https://`.

## Development

Load the folder with Settings → Mods → **Install mod** → **From a local folder (development)…**.

```sh
node --test          # the wiki markup tests
node --check main.js
```

To see what it sends without Coqo:

```sh
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"api":1,"settings":{},"missing":["host","token"]}}' \
  '{"jsonrpc":"2.0","method":"view/open","params":{"instance":1,"view":"issues","kind":"pane","workspace":"w1","params":null}}' \
  | node main.js
```
