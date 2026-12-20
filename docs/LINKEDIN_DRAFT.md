# LinkedIn Post Draft

I tracked down and fixed an Android/Termux self-lock bug in OpenClaw 2026.12.15 that stopped the gateway from starting on mobile.

The symptom:
Every startup failed with:
"OpenClaw state is undergoing offline maintenance by sqlite-maintenance process <PID>... holder <PID> at unknown host, last renewed 0 s ago."

The twist?
That PID was the gateway process itself. No other instance was running, and calling acquireGatewayLock() standalone succeeded every time.

How I traced the root cause:
1. Followed the startup trace into cli.bootstrap.state-upgrade.acquire -> assertGatewayOwnerLeaseStopped(), which spawns a read-only SQLite worker thread (!isMainThread).
2. Checked readGatewayLockProcessNamespace() on Android (process.platform === "android"): it returned null because reading /proc/sys/kernel/random/boot_id isn't available under Termux/Android's sandbox.
3. Because the namespace came back null, classifyGatewayLockProcessNamespace() returned "unknown" instead of "same".
4. OpenClaw's self-ownership checks strictly required (ns === "same" && holder.pid === process.pid) — both in the main state-owner module and the worker-thread checks across bundled workers — so the process failed to recognize its own PID and locked itself out.

The fix:
After backing up the original dist files, I applied a minimal, Android-scoped patch allowing self-ownership when process.platform === "android" and holder.pid === process.pid across the 11 matching main and worker bundles (leaving non-Android behavior untouched).

Full write-up & backup-first scripts: https://github.com/Samarthbeta/openclaw-termux-android-fix

Result:
- Gateway booted cleanly on 127.0.0.1:18789
- All 19 plugins loaded with zero registration failures
- Both the Control UI PWA and the Android Node app paired and connected (operator + node roles live)
- Cleared the stale held "main" agent DB state after switching OPENCLAW_STATE_DIR

Running full local AI gateways on Android forces you to really understand OS sandboxes, PID checks, and worker concurrency. Always read the error PID twice!

#Android #Termux #NodeJS #SQLite #OpenClaw #Debugging #SoftwareEngineering #OpenSource
