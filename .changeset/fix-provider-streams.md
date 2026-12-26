---
"njust-ai": patch
---

- Fix mixed-up arguments when OpenAI models call several tools at once, lost characters with Qwen Code, tool call ids repeated across turns with Gemini and Ollama, and requests that kept running after a task was cancelled; failed OpenAI responses are now reported
