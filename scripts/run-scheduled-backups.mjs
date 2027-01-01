import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function loadEnvFileIfPresent(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function runOffsiteHookIfConfigured(hookPath) {
  if (!hookPath) return { configured: false, ok: null, status: "NOT_CONFIGURED" };
  const resolved = path.resolve(hookPath);
  if (!fs.existsSync(resolved)) {
    return { configured: true, ok: false, status: "HOOK_NOT_FOUND", path: resolved };
  }
  try {
    const { stdout, stderr } = await execFileAsync(resolved, [], {
      env: process.env,
      timeout: 120_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const out = String(stdout || "").trim();
    let parsed = null;
    if (out) {
      const lastLine = out.split(/\r?\n/).pop() || "";
      try {
        parsed = JSON.parse(lastLine);
      } catch {
        parsed = { raw: lastLine.slice(0, 300) };
      }
    }
    return {
      configured: true,
      ok: true,
      status: parsed?.status || "OK",
      details: parsed,
      stderr: stderr ? String(stderr).trim().slice(0, 300) : undefined,
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      status: "HOOK_FAILED",
      error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300),
    };
  }
}

async function main() {
  const rootDir = process.cwd();
  loadEnvFileIfPresent(path.join(rootDir, ".env.production"));
  loadEnvFileIfPresent(path.join(rootDir, ".env"));

  const { resolveBackupEncryptionKey } = await import("../src/lib/backupService");
  const { runScheduledBackupsAndMonitoring } = await import(
    "../src/lib/backupMonitoringService"
  );
  const { resetTenantClientsForTests } = await import("../src/lib/tenant");

  const encInfo = resolveBackupEncryptionKey();
  const offsiteHookPath = (process.env.UAS_BACKUP_OFFSITE_HOOK || "").trim();

  try {
    const summary = await runScheduledBackupsAndMonitoring();
    let offsiteHookResult = {
      configured: Boolean(offsiteHookPath),
      ok: null,
      status: offsiteHookPath ? "SKIPPED_BACKUP_FAILED" : "NOT_CONFIGURED",
    };

    if (summary.ok && offsiteHookPath) {
      offsiteHookResult = await runOffsiteHookIfConfigured(offsiteHookPath);
    }

    console.log(
      JSON.stringify(
        {
          event: "UAS_SCHEDULED_BACKUP_RUN",
          ok: summary.ok && (offsiteHookResult.ok !== false),
          ranAt: summary.ranAt,
          status: summary.status,
          encryptionConfigured: Boolean(encInfo.key),
          encryptionSource: encInfo.source,
          offsiteHookConfigured: Boolean(offsiteHookPath),
          offsiteHookResult,
          tenantsProcessed: summary.tenantsProcessed,
          succeededCount: summary.succeededCount,
          failedCount: summary.failedCount,
          diskUsagePercent: summary.disk.usagePercent,
          diskAvail: summary.disk.availFormatted,
          alertsTriggeredCount: summary.alertsTriggered.length,
          tenants: summary.tenantResults.map((t) => ({
            slug: t.tenantSlug,
            engine: t.engine,
            ok: t.ok,
            filename: t.filename,
            sizeBytes: t.sizeBytes,
            prunedCount: t.pruned?.totalDeleted ?? 0,
            diskThresholdPercent: t.thresholdPercent,
            error: t.error,
          })),
        },
        null,
        2
      )
    );
    await resetTenantClientsForTests();
    if (!summary.ok || offsiteHookResult.ok === false) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error("[run-scheduled-backups] Fatal error:", err);
    await resetTenantClientsForTests().catch(() => {});
    process.exitCode = 1;
  }
}

void main();
