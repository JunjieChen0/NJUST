# @njust-ai/types

## 0.1.0

### Minor Changes

- Add profile-scoped model fallback: `fallbackProvider` / `fallbackConfig` in provider settings, `FallbackApiHandler` with first-chunk failure accounting, Task wiring with per-task reset and chat notification, and nested-fallback stripping to prevent recursive handler chains.

### Patch Changes

- Add support for OpenAI `gpt-5.4-mini` and `gpt-5.4-nano` models.
- Security and robustness fixes from the full review: store fallback-provider credentials in SecretStorage instead of plaintext global state, refuse verification overrides in unattended runs (CLI `--print`/stream, evals) instead of hanging, correct workspace sensitive-file patterns for trailing arguments and redirects, report concurrency-slot rejections instead of silently dropping tool calls, preserve `statusCode` in provider errors, force approval while `permissionRules` is malformed even if another rule source allows the tool, and tighten the state-sequence, memory-store, and CI gate edge cases.
