---
"njust-ai": patch
---

- Keep the task and earlier results when a long conversation is condensed: old messages are no longer dropped at 70% of the context window, the summary is always written by the model, and earlier summaries stay part of the conversation
- Reduce the context reliably when the provider reports that a request is too long
