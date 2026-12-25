---
"njust-ai": patch
---

- Fix tools that were always refused because of a wrong parameter check: reading truncated command output, skills, `lsp`, `sleep` and notebook editing
- Fix tool calls from models that send `null` for optional parameters
- `grep` now applies `exclude` and `contextLines`, and `glob` no longer lists files outside the workspace or blocked by `.rooignore`
- Reads of different places in the same file in one step are no longer treated as duplicates
