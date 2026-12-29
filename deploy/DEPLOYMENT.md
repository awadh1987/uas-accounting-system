# Unified Accounting System (UAS) Enterprise Deployment Guide (`uas-qat`)

## Production Domain: `https://qat.world` & Wildcard `https://*.qat.world`

This guide documents the live cloud deployment topology for `/var/www/uas-qat`.

---

### 1. Live Production Stack & Host Layout
- **Application Directory:** `/var/www/uas-qat` (OS owner: `uas:uas`)
- **Runtime:** Node.js 22 LTS (via `systemd` unit `uas-qat.service`, listening on `127.0.0.1:3000`)
- **Database:** PostgreSQL 16 (per-tenant isolated databases + pooled RLS) via **PgBouncer** (`127.0.0.1:6432`)
- **Reverse Proxy & TLS:** Nginx (`qat.world` / `*.qat.world`) with Let's Encrypt **DNS-01 wildcard certificate**
- **Health Endpoint:** `GET /api/health` (read-only DB/runtime check)

---

### 2. Safe Cloud Build & Standalone Sync

```bash
cd /var/www/uas-qat

# 1. TypeScript & ESLint verification (as uas)
sudo -u uas ./node_modules/.bin/tsc --noEmit --incremental false
sudo -u uas ./node_modules/.bin/eslint -f stylish src/

# 2. Build standalone Next.js bundle and sync static/public/data assets
sudo -u uas npm run build:cloud
# (Runs next build + scripts/sync-standalone.mjs)
```

---

### 3. Controlled Restart & Smoke Test

```bash
# Reload Nginx ONLY after validating hardened config (reference: deploy/nginx/qat.world.hardened.conf)
sudo nginx -t && sudo systemctl reload nginx

# Restart application service
sudo systemctl restart uas-qat.service
sudo systemctl status uas-qat.service --no-pager

# Verify health & headers
curl -sS -o /dev/null -w "%{http_code}\n" https://qat.world/api/health
```

---

### 4. Backups, Retention & Rollback Procedure
- **Pre-deploy DB Snapshot:** Take `pg_dump -Fc` snapshots of all `uas-qat` databases before applying any schema change or migration.
- **Additive Index Rule:** Always apply new PostgreSQL indexes using `CREATE INDEX CONCURRENTLY IF NOT EXISTS`.
- **Rollback:**
  1. Restore the previous standalone build snapshot (or git revision) owned by `uas:uas`.
  2. Restore code files from backup archives if required.
  3. Restart `uas-qat.service` and re-verify `GET /api/health`.
  4. Never run destructive `prisma/seed.ts` against production (blocked unless `UAS_ALLOW_DESTRUCTIVE_SEED=YES`).

---

### 5. Wildcard SSL Certificate (DNS-01)
Let's Encrypt wildcard certificates (`qat.world`, `*.qat.world`) require DNS-01 validation via certbot DNS plugin (not `--nginx` HTTP-01). Ensure renewal hooks validate with `nginx -t` before reloading.
