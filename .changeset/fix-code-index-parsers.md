---
"njust-ai": patch
---

- Release the memory of parsed files, and load each language parser only once
- Fix `.ejs`, `.erb` and `.scala` files, whose definitions could never be listed
- Rebuild the code index when the embedding model changes, instead of mixing vectors of two models
