---
"njust-ai": patch
---

- Fix messages typed after closing a task being queued to that task and lost, and the task header keeping its parent task and size
- Fix the chat staying empty in tasks with several large screenshots
- Keep the images when a message is edited together with a checkpoint restore
- Always show the outside-workspace and protected-file warnings instead of merging such requests into a batch
- Make Ctrl+Shift+. (previous mode) work on common keyboard layouts
- Keep the cursor position when editing a queued message, and the draft when browsing the prompt history during a reply
- Keep files open in the changes panel while a task runs, and show their latest content after another edit
- Show why saving the codebase index settings failed
- Keep endpoints and sign-in settings when editing a cloud agent profile, and forget a stored API key once it is cleared
- Open chat links to local files written as `a.ts:12`, `D:/a.ts` or `file://`
- Fix saving a generated image, highlight C++ and C# code blocks correctly, and remove a retry button that did nothing
