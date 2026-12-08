# financialadvisorsmcp

Read your clients' tax documents with your own AI subscription, from your own computer.

This repo holds the WealFlow parts that run next to a Twenty CRM: the document app, the page reader, a local model adapter and an MCP server. It does not include Twenty itself.

The page reader blacks out every SIN before a page leaves your machine. The AI never sees a SIN, a page image or a fingerprint.

## Set up with your AI chat

Open Claude Code or Codex. Paste this prompt:

```text
Using this repo https://github.com/zarghammir/financialadvisorsmcp, install and set up the
WealFlow MCP server, then follow its onboarding. Ask me what features, guidelines and
documents I want, and guide me step by step. Never ask me to paste a SIN, a client file or
an API key into the chat. Never add a tool that deletes, merges, approves or edits.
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

Set keys only as environment variables of the MCP server, never in the chat. The onboarding saves your answers in `~/.wealflow-mcp`. It never saves a key.

## Choose the model that reads your documents

Set `WEALFLOW_MODEL_PROVIDER` before you start the server.

| Value | What it uses |
| --- | --- |
| `claude-local` (default) | Your own Claude Code login, through `packages/wealflow-local-adapter`. |
| `codex-local` | Your own Codex login. |
| `openai-compatible` | Any OpenAI-style address, such as CLIProxyAPI or OpenRouter. Set `WEALFLOW_MODEL_BASE_URL`, `WEALFLOW_MODEL_API_KEY` and `WEALFLOW_MODEL_NAME`. |

## Rules the server keeps

- A file never passes through the AI model.
- A SIN never goes to the chat. Every tool answer is masked.
- Page words, page images, raw readings and fingerprints are never returned.
- The server has no tool to delete, merge, approve or edit.

## What is here

| Folder | What it does |
| --- | --- |
| `packages/twenty-apps/wealflow-documents` | The Twenty app: upload, read, check and approve documents. |
| `packages/twenty-apps/wealflow-people` | The Twenty app for clients and families. |
| `packages/wealflow-reader` | A local helper that reads pages and masks SINs. |
| `packages/wealflow-local-adapter` | Lets the app use your own Claude Code login. |
| `packages/wealflow-mcp` | The MCP server that guides setup in your AI chat. |

## Status

Early. The server only reads and guides setup.

## Licence

MIT. See `LICENSE`. Twenty is a separate project under its own licence.
