#!/usr/bin/env node
/**
 * Minimal, backup-first Android/Termux workaround for OpenClaw 2026.12.15
 * self-lock bug (missing /proc/sys/kernel/random/boot_id causes namespace="unknown").
 *
 * Usage:
 *   node scripts/patch-android-selflock.mjs          # backup & patch
 *   node scripts/patch-android-selflock.mjs --dry    # preview only
 *   node scripts/patch-android-selflock.mjs --revert # restore originals
 *
 * Non-Android platforms are untouched.
 */
import fs from "node:fs";
import path from "node:path";

const PREFIX = process.env.PREFIX || "/data/data/com.termux/files/usr";
const DIST_ROOT = process.env.OPENCLAW_DIST || path.join(PREFIX, "lib/node_modules/openclaw/dist");
const BACKUP_DIR = path.join(process.env.HOME || ".", "openclaw-patch-bak");

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has("--dry");
const REVERT = args.has("--revert");

const PATTERNS = [
  /if\(([a-zA-Z0-9_$]+===`same`)&&([a-zA-Z0-9_$]+\.pid===process\.pid)\)\{/g,
  /if\(([a-zA-Z0-9_$]+===`same`)&&([a-zA-Z0-9_$]+\.pid===process\.pid&&![a-zA-Z0-9_$]+)\)/g,
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fp = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(fp, out);
    else if (entry.name.endsWith(".mjs") || entry.name.endsWith(".js")) out.push(fp);
  }
  return out;
}

if (REVERT) {
  if (!fs.existsSync(BACKUP_DIR)) {
    console.error("No backup directory found:", BACKUP_DIR);
    process.exit(1);
  }
  let restored = 0;
  for (const bp of walk(BACKUP_DIR)) {
    const rel = path.relative(BACKUP_DIR, bp);
    const dst = path.join(DIST_ROOT, rel);
    console.log(DRY_RUN ? "[dry] restore" : "restored", rel);
    if (!DRY_RUN) fs.copyFileSync(bp, dst);
    restored++;
  }
  console.log(`TOTAL_RESTORED=${restored}`);
  process.exit(0);
}

let patched = 0;
for (const fp of walk(DIST_ROOT)) {
  const src = fs.readFileSync(fp, "utf8");
  let next = src;
  let changed = false;

  for (let i = 0; i < PATTERNS.length; i++) {
    const re = PATTERNS[i];
    re.lastIndex = 0;
    if (re.test(next)) {
      re.lastIndex = 0;
      const suffix = i === 0 ? "{" : "";
      next = next.replace(re, `if(($1||process.platform===\`android\`)&&$2)${suffix}`);
      changed = true;
    }
  }

  if (!changed || next === src) continue;
  const rel = path.relative(DIST_ROOT, fp);
  const bp = path.join(BACKUP_DIR, rel);

  console.log(DRY_RUN ? "[dry] would patch" : "patched", rel);
  if (!DRY_RUN) {
    fs.mkdirSync(path.dirname(bp), { recursive: true });
    if (!fs.existsSync(bp)) fs.copyFileSync(fp, bp);
    fs.writeFileSync(fp, next);
  }
  patched++;
}

console.log(`TOTAL_PATCHED=${patched}`);
console.log(`BACKUPS=${BACKUP_DIR}`);
