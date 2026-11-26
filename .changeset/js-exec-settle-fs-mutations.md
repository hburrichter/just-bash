---
"just-bash": patch
---

js-exec: finish an in-flight filesystem change before returning after a timeout

When the script hit `maxJsTimeoutMs` while blocked in a filesystem call, `js-exec` returned while the call kept running, so a slow write, append or copy could land after the next command had already read the file. `js-exec` now waits for filesystem changes the script started (write, append, copy, rename, remove, mkdir, symlink, chmod) before it returns, with the same exit code and message. It waits at most `maxJsTimeoutMs` more (about 24.9 days when that is `Infinity`); if the change is still running then, the whole `exec()` ends with exit 124 and only a diagnostic on stderr. A cancelled `js-exec` (`timeout`, an aborted `exec()`, `maxExecutionTimeMs`) returns without waiting, as before. Reads, `child_process`, `fetch` and `tools.*` calls are not waited for.
