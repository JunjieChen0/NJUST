---
"njust-ai": patch
---

- Remove API keys that contain dashes, such as `sk-ant-…` and `sk-proj-…`, from command output and logs, and keep ordinary words like "Basic usage" readable
- Find MCP tools with long names or special characters, use the project server's settings when a global server has the same name, and apply a changed MCP timeout at once
- Run Code in the Docker sandbox uses the folder of the file, and a sandbox container that was deleted elsewhere is replaced
- Remove images inside tool results when the provider reports that a request is too large
