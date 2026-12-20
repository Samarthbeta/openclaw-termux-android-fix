# OpenClaw 2026.12.15 on Android/Termux: Root-Cause Analysis & Fixes

This repository documents how I diagnosed and fixed real startup, database, and mobile-app pairing failures while running **OpenClaw `2026.12.15`** natively inside **Termux on Android** (`nodejs-lts 24.24.0`, `termux-api 0.60.1`), along with safe, backup-first recovery scripts and daily ops commands.

> **Security note:** No tokens, API keys, passwords, device IDs, or private logs are included in this repository.

---

## Summary of Issues Found & Fixed

| # | Issue | Root Cause | Fix |
|---|-------|-----------|-----|
| 1 | Gateway fails to start with `sqlite-maintenance` lock error | On Android (`process.platform === "android"`), reading `/proc/sys/kernel/random/boot_id` fails, so `readGatewayLockProcessNamespace()` returns `null` and `classifyGatewayLockProcessNamespace()` returns `"unknown"` instead of `"same"`. Self-ownership checks then reject the gateway's **own PID**. | Minimal Android-scoped self-ownership patch across 2 main modules + 9 worker bundles (with full backups). |
| 2 | Control UI shows *"Agent main database is held for explicit restoration"* | Switching `OPENCLAW_STATE_DIR` between `$PREFIX/tmp/openclaw-state` and `$HOME/.openclaw-state` left `agent_databases` empty and recorded `main` under `report_json.held` in `migration_runs` / `migration_sources`. | Back up `openclaw.sqlite`, register `main` in `agent_databases`, clear `report_json.held`, restart gateway. |
| 3 | Android Node app stuck on *"Opening Gateway connection"* | Both the device pairing **and** the node role pairing need explicit approval on the gateway. | Run both `openclaw devices approve <req-id>` and `openclaw nodes approve <req-id>`, then reconnect. |
| 4 | `openclaw doctor --fix` staging warning on Termux | Android's `/data/data/com.termux/files` directory uses mode `771`, triggering OpenClaw's strict staging-ancestor check. | Documented Termux environment constraint (do not blindly `chmod` Android app directories). |

---

## 1. The Self-Lock Bug: How I Found It

### Symptom
Every `openclaw gateway run --bind loopback --port 18789` attempt failed after ~10–14 seconds:

```text
GatewayLockError: failed to acquire gateway state ownership
OpenClaw state is undergoing offline maintenance by sqlite-maintenance process <PID>,
started ...; retry when it finishes.
holder <PID> at unknown host, last renewed 0 s ago. Stop the holder before retrying.
```

### How I Reasoned Through It
1. **Ruled out external/stale processes:** `ps -ef` showed zero running OpenClaw or Node processes, and `~/.openclaw-state/tmp/openclaw-*/` had no leftover lock files.
2. **Isolated `acquireGatewayLock()`:** Calling `acquireGatewayLock({ role: "sqlite-maintenance", allowInTests: true, waitForTransientSchemaOwner: true })` directly from Node **succeeded** immediately (`ACQUIRED OK!`). That proved the lock file itself wasn't broken.
3. **Followed the stack trace:** In `openclaw gateway run`, the failure always happened at:
   `cli.bootstrap.state-upgrade.acquire` -> `assertGatewayOwnerLeaseStopped()` -> spawns a **read-only SQLite worker thread** (`!isMainThread`) -> calls `assertPersistedStateDatabaseAccessAllowed()`.
4. **Checked namespace resolution on Android:**
   ```text
   process.platform = "android"
   readGatewayLockProcessNamespace() = null
   classifyGatewayLockProcessNamespace(...) = "unknown"
   ```
   Inside `createManagedHandoffBootIdentityReader()`, Android maps to the Linux branch and tries to read `/proc/sys/kernel/random/boot_id`, which isn't accessible in this Termux sandbox.
5. **Spotted the exact failing guard:**
   - First guard in `gateway-state-owner-*.mjs` and worker bundles:
     ```js
     if (ns === `same` && holder.pid === process.pid) {
       assertMaintenance();
       return;
     }
     ```
   - When we patched only that first guard for `process.platform === "android"`, the error **changed immediately** to:
     `Internal state ownership error: this process holds maintenance ownership without an active schema lease or maintenance scope.`
   - That confirmed the **earlier** worker-thread guard was also failing because `ns` was `"unknown"`:
     ```js
     if (ns === `same` && holder.pid === process.pid && !isMainThread) return;
     ```
   - In minified worker bundles, `isMainThread` was mangled into short identifiers (like `!t`, `!ht`, etc.).
6. **Applied the minimal Android-only fix:**
   See [`scripts/patch-android-selflock.mjs`](./scripts/patch-android-selflock.mjs). It backs up every original file to `~/openclaw-patch-bak/` and relaxes only the own-PID check when `process.platform === "android"`. Non-Android behavior is completely untouched.

### Result
- `openclaw gateway run --bind loopback --port 18789` booted cleanly.
- Port `18789` opened with all 19 plugins loaded (`registerFailedCount=0.0`).
- `post-ready.startup-maintenance` completed cleanly.

### Recommended Upstream Fix
Instead of patching compiled bundles, the proper upstream fix is to handle inaccessible `/proc/sys/kernel/random/boot_id` on `process.platform === "android"` inside `createManagedHandoffBootIdentityReader()` and/or `classifyGatewayLockProcessNamespace()`.

---

## 2. Held `main` Agent Database Fix

### Symptom
After connecting the Control UI PWA with the gateway token, the chat showed:

```text
Couldn't load the full chat
Agent main database is held for explicit restoration.
```

### Root Cause
`~/.bashrc` set `OPENCLAW_STATE_DIR` **twice** — first to `$PREFIX/tmp/openclaw-state`, then overriding it to `$HOME/.openclaw-state`. During recovery/migration:
- `agent_deletion_journal` was empty (`[]`).
- `agent_databases` in the active `openclaw.sqlite` was empty (`[]`).
- `migration_runs` and `migration_sources` contained an `agent-deletion-journal-reconstruction` record listing `main` in `report_json.held`.
- OpenClaw's preflight (`openclaw-database-preflight-*.mjs`) refuses admission whenever a store appears in `report_json.held` and isn't registered as live.

### Fix
See [`scripts/unhold-main-agent.mjs`](./scripts/unhold-main-agent.mjs):
1. Stop the gateway cleanly so SQLite WAL flushes.
2. Back up `~/.openclaw-state/state/openclaw.sqlite` to `~/openclaw-db-bak/`.
3. Insert the canonical `main` row(s) into `agent_databases` (matching the schema written by OpenClaw itself).
4. Set `held: []` inside the `agent-deletion-journal-reconstruction` `report_json` rows in `migration_runs` and `migration_sources`.
5. Restart the gateway -> `HELD_HITS=0`, Control UI loads cleanly.

---

## 3. Connecting Both Apps on Android

1. **OpenClaw Control UI (PWA):**
   - URL: `ws://127.0.0.1:18789`
   - Enter the local gateway token from `~/.openclaw/openclaw.json` (`gateway.auth.token`) directly in the app.
2. **OpenClaw Node (Android app):**
   - Use Manual setup: Host `127.0.0.1`, Port `18789`, Unencrypted (loopback only), and paste the gateway token.
   - Approve **both** pairing requests on the gateway:
     ```bash
     openclaw devices approve <device-request-id>
     openclaw nodes approve <node-request-id>
     ```
   - Both roles (`mode=ui role=operator` and `mode=node role=node`) then connect live.

---

## 4. Daily Operations & Restart Commands

See [`scripts/claw-restart.sh`](./scripts/claw-restart.sh):

```bash
# Restart Gateway
pkill -f openclaw-gateway; sleep 2; termux-wake-lock; \
  nohup openclaw gateway run --bind loopback --port 18789 > ~/openclaw-gw.log 2>&1 < /dev/null &

# Check process & logs
ps -ef | grep openclaw-gateway | grep -v grep
tail -n 30 ~/openclaw-gw.log

# Stop Gateway
pkill -f openclaw-gateway
```

### Important Caveats on Android/Termux
- Separate CLI commands (like `openclaw agents list`) run while the gateway is alive can still hit `GatewayLockNamespaceError` due to the same missing `boot_id`. Workaround: stop gateway -> run CLI command -> restart gateway.
- Updating OpenClaw via `npm` may overwrite the patched `dist/` files; re-run `scripts/patch-android-selflock.mjs` after upgrading (if not yet fixed upstream).
- `Termux:API` (`termux-battery-status`, `termux-clipboard-set`) works directly alongside OpenClaw on Termux.

---

## Contents

- `README.md` — full write-up, root-cause timeline, and troubleshooting guide
- `scripts/patch-android-selflock.mjs` — backup-first Android self-lock patcher (supports `--revert`)
- `scripts/unhold-main-agent.mjs` — backup-first held `main` agent recovery script
- `scripts/claw-restart.sh` — simple Termux gateway restart/status helper
- `docs/LINKEDIN_DRAFT.md` — short shareable engineering post summary

---

*Tested on OpenClaw `2026.12.15`, Termux on Android, `nodejs-lts 24.24.0`.*
