---
"njust-ai": patch
---

- Fix Cangjie tools failing to start when the SDK environment script was not run: the SDK's runtime libraries are now found on Windows, Linux and macOS
- Fix Cangjie build errors being paired with the message of the next error, and warnings being counted as errors
- Fix `cjlint` checks on save, which never produced results with SDK 1.x
- Fix the Cangjie symbol index skipping files that use names such as `toString`
- Fix package names in generated Cangjie tests, quick fixes and moved files, which left out the project name
- Fix the Cangjie language server being started twice after a crash, or restarted without end
- Saving a Cangjie file no longer overwrites what you type while it is being formatted
