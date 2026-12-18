---
"deepagents": patch
---

Find the last line that fits `read_file`'s output budget by bisection, so a window of tens of thousands of lines no longer blocks the event loop for seconds.
