---
name: pc
description: How to use the minimal PC shell bridge (shell.exec, shell.job, shell.readMedia) efficiently.
---

You have direct shell access to the user's Linux PC through a minimal toolset:

- `shell.exec`: runs a command via `bash -lc`. Waits up to `waitMs` (default 15s) and automatically detaches into a tracked background job if still running. Set `background: true` for long builds, servers, or watchers.
- `shell.job`: checks `status`, reads `tail`, sends `stdin`, or sends `kill` to a `jobId`.
- `shell.readMedia`: returns an image or binary file from disk (images come back as native visual content).

Nothing else is prescribed for you. How you explore, edit files, write scripts, and verify results is yours to decide.

## Working efficiently

1. **Batch work into scripts.** Instead of 10 sequential tool calls to inspect files, run a single short shell command or script that gathers exactly what you need and prints a concise summary.
2. **Protect your context window.** Pipe verbose commands through `rg`, `head`, `tail`, or `jq`. Every job writes full output to `logPath` on disk—when `truncated: true`, inspect `logPath` selectively rather than dumping the whole file.
3. **Use async jobs for slow work.** Never block on long builds or tests; start with `background: true` (or let `exec` detach) and poll `shell.job` with `action: "status"` or `"tail"`. Never re-run a command just because it detached.
4. **Inspect visuals directly.** When you generate a plot, screenshot, or diagram, call `shell.readMedia` on its path to see it.
5. **Respect approvals.** Destructive commands (`rm -rf`, `sudo`, force pushes) pause for user approval; state clearly why you need them before invoking.
