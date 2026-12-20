#!/usr/bin/env node
/**
 * Backup-first helper to un-hold a preserved OpenClaw "main" agent SQLite database
 * after switching OPENCLAW_STATE_DIR between $PREFIX/tmp/openclaw-state and $HOME/.openclaw-state.
 *
 * Stop the gateway before running this script:
 *   pkill -f openclaw-gateway; sleep 2
 *   node scripts/unhold-main-agent.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const HOME = process.env.HOME;
const STATE_DIR = process.env.OPENCLAW_STATE_DIR || path.join(HOME, ".openclaw-state");
const STATE_DB = path.join(STATE_DIR, "state", "openclaw.sqlite");
const BACKUP_DIR = path.join(HOME, "openclaw-db-bak");

if (!fs.existsSync(STATE_DB)) {
  console.error("State DB not found:", STATE_DB);
  process.exit(1);
}

fs.mkdirSync(BACKUP_DIR, { recursive: true });
const backupPath = path.join(BACKUP_DIR, `openclaw.sqlite.${Date.now()}.bak`);
fs.copyFileSync(STATE_DB, backupPath);
console.log("BACKUP_SAVED:", backupPath);

const db = new DatabaseSync(STATE_DB);
const now = Date.now();

const candidates = [
  { key: "agents/main/agent/openclaw-agent.sqlite", file: path.join(STATE_DIR, "agents/main/agent/openclaw-agent.sqlite") },
  { key: path.join(HOME, ".openclaw/agents/main/agent/openclaw-agent.sqlite"), file: path.join(HOME, ".openclaw/agents/main/agent/openclaw-agent.sqlite") },
];

const ins = db.prepare(
  "INSERT OR REPLACE INTO agent_databases (agent_id, path, schema_version, last_seen_at, size_bytes) VALUES (?, ?, ?, ?, ?)"
);

for (const c of candidates) {
  if (!fs.existsSync(c.file)) continue;
  const agentDb = new DatabaseSync(c.file, { readOnly: true });
  const meta = agentDb.prepare("SELECT schema_version FROM schema_meta LIMIT 1").get();
  agentDb.close();
  const size = fs.statSync(c.file).size;
  ins.run("main", c.key, meta?.schema_version ?? 48, now, size);
  console.log("REGISTERED:", c.key, size);
}

for (const [tbl, idCol] of [
  ["migration_runs", "id"],
  ["migration_sources", "source_key"],
]) {
  const rows = db
    .prepare(`SELECT ${idCol}, report_json FROM ${tbl} WHERE ${idCol} LIKE 'agent-deletion-journal-reconstruction%'`)
    .all();
  for (const r of rows) {
    const j = JSON.parse(r.report_json);
    j.held = [];
    db.prepare(`UPDATE ${tbl} SET report_json = ? WHERE ${idCol} = ?`).run(JSON.stringify(j), r[idCol]);
    console.log("CLEARED_HELD:", tbl, r[idCol]);
  }
}

db.close();
console.log("DONE. Now restart the gateway with scripts/claw-restart.sh");
