---
"njust-ai": patch
---

- Keep an edited command pattern in the command permissions list, so allowing it no longer allows the original, broader pattern
- Pressing Enter on the cancel button of the delete-task dialog no longer deletes the task
- Open global slash commands, verification logs and delivery diffs that are stored outside the workspace
- Look up Ollama, LM Studio and LiteLLM models with the address and key being edited, not only the saved ones
- Fix typing in the inline-completion delay and line-limit fields, the displayed default command delay, and VS Code LM models whose family contains a slash
- Highlight multi-line comments and strings correctly in diffs, and never show highlighting of an earlier diff
- Highlight Cangjie class, function and macro names, and raw strings in single quotes
- Open and index Swift files without freezing the editor for about ten seconds
