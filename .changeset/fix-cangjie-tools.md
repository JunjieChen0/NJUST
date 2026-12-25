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
- "Run test" on a Cangjie test case runs that case instead of skipping every test, also in a nested project; cjpm tasks can be used from `tasks.json` and as a debug build step; debugging with an SDK whose `cjdb` has no debug adapter now says so.
- Fix the built-in Cangjie templates that did not compile (HTTP server, CLI tool, data processing, concurrency)
- Fix Cangjie call and type hierarchy, which listed calls of the whole file and unrelated types, and type hints that repeated a written type
- Give the AI the symbols of packages imported by single name, with a modifier or in braces
- Fix Cangjie definitions being missed or misread when comments, strings, generics or macros appear in the code, which also affected rename and the symbol index
- Correct the Cangjie guidance and compile error advice given to the AI, checked against the cjc 1.0 compiler
- Stop refusing valid Cangjie files: macro packages, commented package lines and `build.cj`
- Fix Cangjie code snippets that did not compile, and let inline completion find examples in the bundled documentation
- Keep your learned fixes file when it contains a syntax error, instead of replacing it with an empty one
