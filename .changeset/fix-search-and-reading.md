---
"njust-ai": patch
---

- Accept common patterns such as `(import|export).*foo` in file search, report invalid patterns, and keep matches from the last file and from files that are not UTF-8
- Read only the requested lines when the model sets a line limit, and fix text extraction from PDF, Word, Excel and notebook files
- Save notebooks after the AI edits them
- Fix garbled Chinese text and refused connections in the built-in MCP tools server
