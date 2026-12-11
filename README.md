# financialadvisorsmcp

Read your clients' tax documents with your own AI subscription, from your own computer.

This repo holds the WealFlow parts that run next to a Twenty CRM: the document app, the page reader, a local model adapter and an MCP server. It does not include Twenty itself.

The page reader blacks out every SIN before a page leaves your machine. The AI never sees a SIN, a page image or a fingerprint.

[![Watch the one-minute demo video: the Financial Advisor MCP logo beside the Today page, with 6 documents read and 4 lines to check](packages/wealflow-mcp/docs/img/demo-video-poster.jpg)](packages/wealflow-mcp/docs/video/financial-advisor-mcp-demo.mp4)

A one-minute look at the demo, with sound. Every person and company in it is made up.

## What it looks like

These are pages the MCP server shows inside the chat, taken from the demo. Every person and company on them is made up.

What needs you today, with one button per row:

![The Today page: 6 documents read, 4 lines to check, 1 document with no client match, 1 that could not be read and 1 being read, each with a button](packages/wealflow-mcp/docs/img/demo-today.png)

One client: documents by year, key T1 and notice of assessment values, and notes:

![The client page for Wei Chen: three documents, T1 lines for 2025 and 2024, notice of assessment lines for 2025, one note, and the buttons Family, Edit details and Check 1 line](packages/wealflow-mcp/docs/img/demo-client.png)

The lines the reader was unsure about, each with Approve, Fix and Reject:

![The Check values page: 4 lines to check for Chen Holdings Ltd, Lin Chen and Wei Chen, each with an amount and the buttons Approve, Fix and Reject, and Approve all at the top](packages/wealflow-mcp/docs/img/demo-check.png)

## Set up with your AI chat

Open Claude Code or Codex. Paste this prompt:

```text
Using this repo https://github.com/zarghammir/financialadvisorsmcp, install and set up the
WealFlow MCP server, then follow its onboarding. Ask me what features, guidelines and
documents I want, and guide me step by step. Never ask me to paste a SIN, a client file or
an API key into the chat. Never add a tool that deletes or merges records, and never let the
AI save a change without me pressing a button or saying yes.
```

Your AI then does these steps:

1. Clone the repo and check that Node 24 or newer is installed.
2. Register the server. For Claude Code:

   ```sh
   claude mcp add wealflow -- node /path/to/financialadvisorsmcp/packages/wealflow-mcp/src/server.ts
   ```

   For Codex:

   ```sh
   codex mcp add wealflow -- node /path/to/financialadvisorsmcp/packages/wealflow-mcp/src/server.ts
   ```

3. Call the tool `onboarding_start`. The server asks you what you need, one question at a time.
4. Call the tool `doctor`. It checks the CRM address, the key and the model setting.

Set keys only as environment variables of the MCP server, never in the chat. The onboarding saves your answers in `~/.wealflow-mcp`. It never saves your API key. The server also keeps a secret there that it makes itself, to sign the buttons on its pages.

## Try the demo in Claude Desktop

The demo runs on a made-up family, with no account, no CRM and no real client data.

1. Download `wealflow-demo.mcpb` from the [latest release](https://github.com/zarghammir/financialadvisorsmcp/releases/latest).
2. Open that file with Claude Desktop, or drag it onto Settings, then Extensions. Claude shows "Financial Advisor MCP (demo)". Press **Install**.
3. Start a new chat and type: **What needs me today?**

To make the file yourself instead: in `packages/wealflow-mcp`, run `npm run bundle:demo` (Node 24 or newer, nothing to install). It writes `bundle-out/wealflow-demo.mcpb` and prints where it is.

Tested on a Mac. Windows is not yet tested. Claude Desktop runs the installed file itself; the file asks for Node 22 or newer.

This is a demo. Saving to your own clients from the chat is not connected yet.

The file always runs in demo mode: no setting can point it at real clients. Full steps, and how to remove it: [`packages/wealflow-mcp/docs/install-demo.md`](packages/wealflow-mcp/docs/install-demo.md).

You can also run the server itself in demo mode: set `WEALFLOW_MCP_DEMO=1` when you register it.

## Choose the model that reads your documents

Set `WEALFLOW_MODEL_PROVIDER` before you start the server.

| Value | What it uses |
| --- | --- |
| `claude-local` (default) | Your own Claude Code login, through `packages/wealflow-local-adapter`. |
| `codex-local` | Your own Codex login. |
| `openai-compatible` | Any OpenAI-style address, such as CLIProxyAPI or OpenRouter. Set `WEALFLOW_MODEL_BASE_URL`, `WEALFLOW_MODEL_API_KEY` and `WEALFLOW_MODEL_NAME`. |

## Rules the server keeps

- A file never passes through the AI model.
- A SIN never goes to the chat. Every tool answer and every page is masked.
- Page words, page images, raw readings and fingerprints are never returned.
- Nothing can be deleted or merged from the chat.
- The server can show pages inside the chat (with `WEALFLOW_MCP_PAGES=1`, or in demo mode, in a chat app that shows pages, such as Claude Desktop). There, only a button a person presses on a page saves: approve or fix a value, reject a value, edit a client's details, add a client, link a family member, add a note, or file a document on its client. The AI's own save tools are not offered there, and a save the page did not send is refused.
- Where pages are off, or the chat app does not show them, the AI can reject a value, add a note or link a family member, always in two steps. The first step says what would change and changes nothing. The second needs the code the first gave, within 5 minutes, and the AI is told to ask you before it.
- In demo mode, a save changes only the made-up demo data, and only while the server runs. Connected to a real WealFlow CRM, saving from the chat is not connected yet: every save answers so and changes nothing.

## What is here

| Folder | What it does |
| --- | --- |
| `packages/twenty-apps/wealflow-documents` | The Twenty app: upload, read, check and approve documents. |
| `packages/twenty-apps/wealflow-people` | The Twenty app for clients and families. |
| `packages/wealflow-reader` | A local helper that reads pages and masks SINs. |
| `packages/wealflow-local-adapter` | Lets the app use your own Claude Code login. |
| `packages/wealflow-mcp` | The MCP server: setup in your AI chat, client questions, and pages in the chat (Today, client, family, check values, edit, new client, match). |
| `patches` | WealFlow's edits to Twenty itself, as one AGPL-3.0 patch. See `patches/README.md`. |

The apps run on stock Twenty. Some screens need the patch: the Find button, the simpler sidebar, document categories and the client tabs. Apply the patch to the Twenty commit named in `patches/README.md` if you want them.

## Status

Early. Against a real CRM the server reads and guides setup; saving from the chat is not connected yet. The demo shows what the pages will do.

## Licence

MIT. See `LICENSE`. The one exception is the `patches` folder: it changes Twenty, so it is AGPL-3.0. See `patches/LICENSE`. Twenty is a separate project under its own licence.
