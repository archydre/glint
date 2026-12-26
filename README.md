# Glint MCP (`glint-mcp`)

Minimalist, browser-agnostic MCP automation and live debugger for **Google Chrome, Brave, Chromium, Microsoft Edge, Vivaldi, and Opera**.

Designed for multi-agent workflows:
- **Per-task / per-session tab groups** (`group: "DEMO-1"` or `GLINT_GROUP`), reusing existing groups by exact title without ever creating duplicates.
- **Automatic per-client tab cleanup**: each MCP client tracks the tabs it opened and closes only its own tabs on disconnect (unless `keep_open: true`).
- **True per-tab parallel queues**: multiple agents operating on different tabs/groups execute concurrently without blocking each other.
- **Activity edge glow**: animated viewport border glow + discrete status pill in the group's color whenever an agent is acting, automatically hidden during screenshots.
- **Token-efficient & expressive tools**: scoped `browser_snapshot` (`selector`, `interactive_only`, `search`), `network_idle` & `console_clean` waits, `select` by visible label or value, `browser_extract` (tables/links/forms), and `browser_storage`.
- **Fewer round trips**: actions wait for the element, target it by `role` + `name`, and report what changed (messages, URL, new tabs, console errors). Snapshots are a compact tree with stable uids.
- **You and the agent in the same browser**: agents leave short comments on the page (`note`), and the side panel shows the history and lets you point at an element and write to the agent.
- **1-command setup + zero-copy-paste auto-pairing**: interactive browser selector, automatic Native Messaging registration, and idempotent MCP client setup.

## Demo

Glint recorded this browser test on a local page. The agent clicks buttons by their accessible names, checks the cart count after each click, and verifies the cart is empty after clearing it.

![Glint clicks Add to cart twice, then Clear cart. The status goes from empty to one item, two items, and back to empty.](docs/media/glint-browser-demo.gif)

---

## Quick Start

Requires **Node.js >= 22** and a Chromium-based browser (125+).

```bash
git clone https://github.com/archydre/glint.git
cd glint
npm ci

# Interactive setup wizard (browser selector + MCP client auto-config + Native Messaging)
npm run setup

# Or non-interactively for all detected browsers and clients
npm run setup -- --yes
```

Then load the extension once in your selected browser:
1. Open the browser's extensions page printed by setup (`chrome://extensions`, `brave://extensions`, `edge://extensions`, etc.) and enable **Developer mode**.
2. Click **Load unpacked** and select the `extension/` folder printed by setup (or run `node bin/cli.js launch` to open the browser with `--load-extension` preloaded; official Google Chrome and Edge builds ignore that flag, so use **Load unpacked** there).
3. Pairing happens **automatically via Native Messaging** — no manual token copy-paste needed. Run `npm run doctor` to verify health.

---

## CLI Commands

Run them from the clone as `node bin/cli.js <command>`, or run `npm link` once to get the `glint` command.

- `glint setup [--yes] [--browsers chrome,brave,chromium,edge,vivaldi,opera|all] [--clients codex,claude,agy,gemini,cursor,opencode,vscode|all] [--silent-debugger] [--dry-run]`
- `glint launch [--browser <id>]` — opens the chosen browser with the unpacked extension loaded.
- `glint doctor [--json]` — checks Node version, pairing token, Native Messaging manifests, detected browsers, configured MCP clients, and ports (`47651`/`47652`).
- `glint serve` — starts the stdio MCP server (same as `node server.js`).

Supported MCP clients auto-configured by `setup`:
- OpenAI Codex CLI (`~/.codex/config.toml`)
- Claude Code (`~/.claude.json`)
- Antigravity CLI (`agy mcp add`)
- Gemini CLI (`~/.gemini/settings.json`)
- Cursor (`~/.cursor/mcp.json`)
- OpenCode (`~/.config/opencode/opencode.json`)
- VS Code (`~/.config/Code/User/mcp.json`)

---

## MCP Tools

| Tool | Behavior |
| --- | --- |
| `browser_status` | Bridge/extension status, version mismatches, active groups, running tab tasks, capabilities, dialogs, and active test report. |
| `browser_tabs` | Lists owned tabs with `group_title`, `group_color`, `owned_by_me`, `keep_open`; `include_existing: true` shows non-owned tabs. |
| `browser_open` | Opens `url` in a named `group` (defaults to `GLINT_GROUP` / `"AI"`), reusing any existing group with that title. Supports `reuse: true` and `keep_open: true`. |
| `browser_tab` | `activate`, `close`, `reload`, `back`, `forward`, `adopt`, `close_group`, `close_mine`, `keep_open`. |
| `browser_snapshot` | Indented accessibility tree (`button "Save" [e12] disabled`), scoped by `selector`/`uid`, `interactive_only` or `search`. A `uid` stays valid while its element exists. `format: "json"` returns structured nodes. |
| `browser_find` | Finds elements from a description (`"delete product 123"`, `"search field"`) using words, pt/en synonyms, icons and the surrounding row or section. Returns `uid`s, and says so when there is no clear match. It is a word search, not a model. |
| `browser_act` | `click`, `right_click`, `double_click`, `triple_click`, `move`, `hover`, `fill`, `type_text`, `autocomplete`, `press_key`, `select` (by value or visible label), `check`, `uncheck`, `clear`, `focus`, `scroll`, `scroll_into_view`, `drag`, `upload`, `tap`, `swipe`, `pinch`, `navigate`. Waits up to `timeout_ms` (3000) for the element, and returns changes under `page` (`observe`: `summary`, `changes`, `none`). `select` also handles ARIA/select2 lists, and `press_key` accepts `repeat`. `autocomplete` types, waits for the suggestions, clicks `option` and confirms. `by_key: true` makes `fill` and `type_text` send real keyboard events. Leaving a page with unsaved changes fails with `UNSAVED_CHANGES` unless `discard_changes: true`. |
| `browser_fill_form` | Fills up to 30 fields from `{field: value}` (label, placeholder, name, id, uid or CSS selector) and returns what each field kept, including changes made by the page. Does not submit. |
| `browser_batch` | Up to 30 ordered actions/waits/assertions in one call without interleaving on that tab. |
| `browser_wait` / `browser_assert` | Conditions: `text`, `url`, `visible`, `hidden`, `value`, `checked`, `count`, `network`, `network_idle`, `console_clean`, `javascript`; `browser_wait` also accepts `user_message` (up to 55 s). `visible` needs one visible match, `hidden` needs none. `network_idle` ignores long polls and streams, and lists them under `ignored`. A timeout reports what the last check saw. |
| `browser_extract` | Extracts `text`, `article` (main content without menus or footers),  `html`, `links`, `table` (headers + rows), or `form_values` in a single call. |
| `browser_storage` | Reads or modifies `localStorage`, `sessionStorage`, or `cookies` (`get`, `set`, `remove`, `clear`), redacting sensitive keys. |
| `browser_screenshot` | PNG or JPEG capture (viewport, `full_page`, `clip`, or one element), with optional `max_width` and `zoom`. `clip` is relative to the viewport. Waits for a loading page (up to 3 s), and `full_page` keeps fixed bars at the page's edges. Masks password/sensitive inputs and hides pointer/edge glow by default. |
| `browser_record` | `start`, act, `stop`: saves an animated GIF with cursor, captions and agent notes in `~/.local/share/glint/recordings/`. Password fields are masked; other data on the page is visible in the file. One tab, up to 60 frames. |
| `browser_console` / `browser_network` / `browser_network_body` | Bounded console & network logs and explicit response body inspection with secret redaction. |
| `browser_evaluate` / `browser_cdp` | Controlled JS evaluation and safe CDP commands. |
| `browser_emulate` / `browser_network_mock` / `browser_dialog` / `browser_downloads` / `browser_control` | Device/network emulation, request mocking, JS dialogs, download tracking, and pause/resume/stop of the agent's own work. |
| `browser_test_start` / `browser_test_finish` | Generates local HTML & JSON test reports with failure screenshots and automatic environment restoration. |

Elements can be targeted by `role` + `name` (with `nth`), `uid`, or `selector`. An ambiguous target is an error that lists the candidates.

---

## Working together in the browser

- **Agent comments**: `note` (up to 120 characters) on `browser_open`, `browser_act`, `browser_wait`, `browser_batch` and batch steps shows a small balloon for a few seconds. It is excluded from snapshots, assertions and screenshots. The page's own scripts can read it, so it must not contain sensitive data. Turn it off in the popup.
- **Side panel**: open it from the popup to see each agent's actions and comments, pause or stop everything, and write to an agent. **Point at element** sends the element you click along with your message.
- **Delivery**: MCP cannot interrupt a model, so your message arrives as `user_messages` with that agent's next tool result, or immediately if it is waiting with `condition: "user_message"`.
- **Control**: a pause or stop you make in the extension applies to every agent and only you can undo it. `browser_control` affects only the agent that calls it.
- **Privacy**: typed text is returned to the agent only when the field is not a password/token field and `sensitive` was not set. The history never stores typed text.

### Upgrading to 3.3

- Tabs stay with their agent when the extension reloads, as long as they are still in their group.
- `type_text` with a target now types in that target. Before, it ignored the target and typed in the focused field.
- `press_key` Enter now acts like the real key: it can submit a form or add a line to a text area.
- `visible` and `hidden` consider every match instead of only the first one.
- The new tools need the new extension: reload it and restart the MCP clients and broker together.

### Upgrading from 3.0

- `browser_snapshot` returns text by default; use `format: "json"` for nodes. Uids look like `e12`.
- `browser_control stop` no longer stops other agents.
- Reload the extension and restart the MCP clients and broker together; `npm run doctor` reports mismatched versions.

---

## Architecture & Multi-Agent Coordination

1. Each MCP session (`server.js`) connects to the shared local broker (`127.0.0.1:47652`) with a unique `client_id`.
2. The first client auto-spawns `src/broker.js` in the background, which bridges the browser extension (`127.0.0.1:47651`) using a local `0600` pairing token.
3. The extension maintains per-tab execution queues (`extension/controller.js`) and per-tab ownership (`client_id`, `groupTitle`, `keepOpen`) in `chrome.storage.session`.
4. When a client disconnects, `broker.js` sends `client_disconnected` so the extension closes only tabs opened by that client (unless `keep_open: true` or toggled off in the extension popup).

---

## Development & Testing

```bash
npm run test:unit
npm run test:browser
```

- `npm run test:unit` runs all unit, grouping, pointer/overlay, broker/lifecycle, setup/Native Messaging, and MCP JSON-RPC tests.
- `npm run test:browser` launches an isolated headless Chromium instance with a temporary profile and verifies real extension behavior end-to-end. Set `CHROMIUM_BINARY` to run the same tests on another supported browser. Version 3.3.0 was tested on Chromium and Brave, and 3.2.0 also on Chrome and Edge, all on Linux. Vivaldi and Opera use the same engine but were not tested. Firefox and Safari are not supported: they have no `chrome.debugger` API.

## Security

Glint gives an AI agent access to your real browser session. Read [SECURITY.md](SECURITY.md) for the risks, the built-in protections and how to report a vulnerability.

## License

[MIT](LICENSE)
