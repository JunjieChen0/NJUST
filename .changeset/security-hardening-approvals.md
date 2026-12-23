---
"njust-ai": minor
---

Security hardening for approvals and the built-in MCP Tools Server.

**Breaking:** the MCP Tools Server now always requires a Bearer token, including on localhost, and no longer accepts requests from web pages. A token is generated on first start; run "MCP Tools Server: Copy Access Token" and add it to your MCP clients.

- Bulk deletes, force pushes, `git reset --hard` and similar irreversible commands now need confirmation in bypass mode, including their PowerShell and cmd.exe forms, and are refused when bypass runs unattended. Single-file deletes and `git commit` run without a prompt.
- Allowlisted commands ask first when they would write their output to a file.
- Git metadata and hooks, CI workflows, `.njust-ai/` and nested configuration folders are write-protected, also in bypass mode. Enable auto-approval of protected files to skip the prompt.
- Cloud Agent searches skip credential files, and its read approvals show what will be accessed.
- Unattended mode set by the CLI now reaches the approval checks.
