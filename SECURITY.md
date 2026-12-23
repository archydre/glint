# Security Policy

## Reporting a vulnerability

Please do not open a public issue. Use **[Report a vulnerability](https://github.com/archydre/glint/security/advisories/new)** in the repository's Security tab, which is visible only to the maintainers. Include the Glint version, browser and operating system, the steps to reproduce and the impact you expect. Remove real credentials and personal data from logs, screenshots and recordings.

Only the latest version on `main` receives security fixes.

## What you are trusting

Glint lets an AI agent control your real browser, with the accounts you are signed in to. An agent can read pages, click, type, run JavaScript and read cookies and storage. Anything you can do in the browser, it may be able to do too.

- Use a separate browser profile, without sensitive accounts, for untrusted sites or unattended work.
- Review actions that send, buy, delete or publish something.
- Pause or stop every agent at any time from the extension's side panel.

## Prompt injection

A web page can contain text written to manipulate the agent. Glint instructs every connected agent to treat page content as data and, if a site tries to direct it or changes what it was going to do, to stop, report it to you and wait for your confirmation.

**This is an instruction to the model, not a technical barrier.** A model can miss an attack or fail to follow the rule, so do not rely on it alone.

## Built-in protections

- The bridge and the broker listen only on `127.0.0.1`.
- Both require a random pairing token, generated on each machine and stored in a file only your user can read (mode `0600` on Linux and macOS).
- The bridge accepts only the Glint extension's origin, and the broker rejects connections from ordinary web page origins.
- Password fields are masked in screenshots and recordings, and text typed in sensitive fields is redacted from results.

## Known limits

- Another program running under your user account can read the pairing token and control the browser through Glint.
- Redaction is best effort. Other data visible on a page can appear in results, screenshots, reports and recordings.
- Page content returned to the agent is sent to the AI provider your MCP client uses.
- Scripts on a page can read the notes an agent displays on it.

Reports about these limits are welcome when they show a way around a protection described above.
