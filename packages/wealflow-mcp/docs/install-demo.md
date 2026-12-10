# Try WealFlow in Claude Desktop (demo)

The demo shows WealFlow inside your own Claude Desktop, on a made-up family (the Chens).
You need no account and no sign-in. It never sees a real client and sends nothing to WealFlow.

Tested on a Mac (double-click the file, then **Install**). Windows is not yet tested.

## Add it

1. Download `wealflow-demo.mcpb` from the latest release of the financialadvisorsmcp repo on GitHub (Releases, then the one marked Latest) and save it anywhere, for example Downloads. You can also make the file yourself (see "Making the file" below).
2. Open Claude Desktop. Use the newest version (Claude menu, then Check for Updates).
3. Double-click `wealflow-demo.mcpb`. If Claude does not open it, go to Settings, then Extensions, and drag the file onto that window.
4. Claude shows "Financial Advisor MCP (demo)". Press **Install**. The pages it shows in the chat are titled WealFlow: that is the same demo.
5. Start a new chat and type: **What needs me today?**

Claude answers with the made-up family's work for today, on a WealFlow page in the chat.

## Remove it

1. In Claude Desktop, go to Settings, then Extensions.
2. Choose **Financial Advisor MCP (demo)** and press **Uninstall** (or turn it off to keep it for later).

Removing it deletes everything the demo kept. Nothing else on your computer changes.

## Making the file

From `packages/wealflow-mcp`, run `npm run bundle:demo` (Node 24 or newer, nothing to install). It prints where the file is and how big it is
(in `bundle-out`, which git ignores). The file always runs in demo mode: no setting can switch it to real clients.
Claude Desktop runs the installed file itself; the file asks for Node 22 or newer. It is under the MIT licence, and
carries the licence text as `LICENSE`.
