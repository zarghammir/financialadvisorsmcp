# wealflow-mcp

A zero-dependency local MCP server (stdio, JSON-RPC 2.0, newline-delimited) for WealFlow.
It runs on the advisor's own machine with Node 26 (type stripping). No npm install.

## Run

```sh
node /path/to/wealflow/packages/wealflow-mcp/src/server.ts
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `WEALFLOW_API_URL` | `http://localhost:3000` | WealFlow CRM base URL. |
| `WEALFLOW_API_KEY` | unset | Bearer key for the CRM REST API. |
| `WEALFLOW_MODEL_PROVIDER` | `claude-local` | `claude-local`, `codex-local` or `openai-compatible`. |
| `WEALFLOW_CLAUDE_ADAPTER_PORT` | `3499` | Port of the local Claude adapter. |
| `WEALFLOW_MODEL_BASE_URL` | `http://127.0.0.1:8317/v1` | Base URL for CLIProxyAPI or OpenRouter. |
| `WEALFLOW_MODEL_API_KEY` | unset | API key for OpenAI-compatible providers. |
| `WEALFLOW_MODEL_NAME` | unset | Model name for OpenAI-compatible providers. |
| `WEALFLOW_STATE_DIR` | `~/.wealflow-mcp` | Directory for the onboarding state file. |

## Tools

- `onboarding_start` — reset or resume onboarding, returns the first question.
- `onboarding_status` — where the user is and what is left.
- `onboarding_answer` — store an onboarding answer and return the next question.
- `doctor` — check the CRM URL, API key, model provider and state dir.
- `list_features` — list the available features and their status.
- `guidelines` — read the rules the server follows.
- `find_client` — search people by name (max 10 results).
- `document_status` — count documents by status for one client.
- `what_needs_me` — totals of documents ready for check and facts waiting, plus a news line.
- `upload_help` — how to upload files (WealFlow website upload widget; a chat upload link is planned in #1279 P5).

## Tests

```sh
node --test /path/to/wealflow/packages/wealflow-mcp/e2e/
```
