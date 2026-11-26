---
"just-bash": patch
---

Stop `awk`, `sed`, `grep` and `rg` at `executionLimits.maxExecutionTimeMs` while they process one large input. These commands ran their whole input in a synchronous loop, so the deadline was reported only after the command finished, however long that took. They now check the deadline inside those loops and exit 124 with `bash: <command> exceeded execution deadline (<n>ms)`: awk before each record, loop iteration and user function call, sed before each cycle and script command, grep and rg in the shared matching loop, before grep's whole-file literal prefilter, and in rg's `--json` output loop.
