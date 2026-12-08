import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { AGRICULTURE_SECTOR_CODES, AGRICULTURE_SECTOR_PROFILES } from "../src/lib/agriculture/agriSectorEngine";
import { parseBulkOrderText } from "../src/lib/clientPortal/bulkRequestParser";
import { DEFAULT_TENANT_FORM_CONFIG, normalizeTenantFormConfig } from "../src/lib/clientPortal/portalConfig";
import { THEME_PRESETS } from "../src/lib/themeEngine";

const ROOT = process.cwd();

function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe("Deep Slate + Botanical Green & Harvest Gold Palette, Hover/Pin Sidebar & Agriculture Cleanup", () => {
  it("applies Deep Slate surface hierarchy with Botanical Green & Harvest Gold tokens and zero dark-green washes", () => {
    const css = fs.readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");
    const manifest = fs.readFileSync(path.join(ROOT, "public/manifest.json"), "utf8");
    const webmanifest = fs.readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8");

    for (const token of [
      "#0b1120",
      "#0f172a",
      "#1e293b",
      "#f8fafc",
      "#15803d",
      "#16a34a",
      "#ca8a04",
      "#eab308",
      "--accent-gold",
      ".gold-badge",
      ".gold-bg",
      ".slate-surface-deep",
    ]) {
      assert.ok(css.includes(token), `globals.css missing palette token: ${token}`);
    }

    for (const oldWash of ["#07130d", "#0d1f15", "#132a1e", "#f7fbf7", "#eef7ee", "#0f1f14", "#1f402e"]) {
      assert.equal(css.includes(oldWash), false, `globals.css still contains green wash: ${oldWash}`);
    }

    assert.equal(manifest.includes("#f7fbf7"), false);
    assert.equal(webmanifest.includes("#f7fbf7"), false);
    assert.ok(manifest.includes("#0f172a"));
    assert.ok(webmanifest.includes("#0f172a"));
    assert.ok(THEME_PRESETS.some((p) => p.id === "dark" && p.swatch === "#0f172a"));
    assert.ok(THEME_PRESETS.some((p) => p.id === "emerald" && p.swatch === "#15803d"));
  });

  it("provides hierarchical collapsible SidebarNav with hover auto-reveal/auto-hide grace timer, keyboard/Escape support, and تثبيت pin toggle", () => {
    const sidebar = fs.readFileSync(path.join(ROOT, "src/components/SidebarNav.tsx"), "utf8");
    const shell = fs.readFileSync(path.join(ROOT, "src/components/UasAppShell.tsx"), "utf8");

    for (const marker of [
      'data-testid="desktop-sidebar-nav"',
      'data-testid="sidebar-pin-toggle"',
      "تثبيت",
      "aria-pressed={pinned}",
      "onMouseEnter={handlePointerEnter}",
      "onMouseLeave={handlePointerLeave}",
      "260",
      "onFocusCapture={handleFocusCapture}",
      "onBlurCapture={handleBlurCapture}",
      "Escape",
      "aria-expanded=",
      "sidebar-agri-sector-",
      "AGRICULTURE_SECTOR_CODES",
    ]) {
      assert.ok(sidebar.includes(marker), `SidebarNav.tsx missing: ${marker}`);
    }

    assert.ok(shell.includes("uas_sidebar_pinned_v1"));
    assert.ok(shell.includes("selectedAgriSector"));
    assert.ok(shell.includes("onSelectAgriSector"));
  });

  it("removes commercial-sector references across UI/app and enforces 7 agricultural sectors + clean علاقية unit", () => {
    const uiFiles = [
      ...collectFiles(path.join(ROOT, "src/components"), [".ts", ".tsx"]),
      ...collectFiles(path.join(ROOT, "src/app"), [".ts", ".tsx"]),
    ];

    for (const file of uiFiles) {
      const content = fs.readFileSync(file, "utf8");
      assert.equal(
        content.includes("القطاع التجاري"),
        false,
        `${path.relative(ROOT, file)} still contains القطاع التجاري`
      );
    }

    assert.deepEqual([...AGRICULTURE_SECTOR_CODES], [
      "QAT",
      "VEGETABLES",
      "FRUITS",
      "CROPS_GRAINS",
      "LIVESTOCK",
      "DAIRY",
      "HERBS_SPICES_INPUTS",
    ]);
    for (const sec of AGRICULTURE_SECTOR_CODES) {
      assert.ok(AGRICULTURE_SECTOR_PROFILES[sec]?.arName);
    }

    const bunchUnit = DEFAULT_TENANT_FORM_CONFIG.unitOptions.find((u) => u.code === "QAT_BUNCH");
    assert.ok(bunchUnit);
    assert.equal(bunchUnit.labelAr, "علاقية");
    assert.equal(
      DEFAULT_TENANT_FORM_CONFIG.unitOptions.some((u) => u.labelAr.includes("علاقية قات")),
      false
    );

    const normalizedLegacy = normalizeTenantFormConfig({
      unitOptions: [{ code: "QAT_BUNCH", labelAr: "علاقية قات" }],
    });
    assert.equal(normalizedLegacy.unitOptions[0]?.labelAr, "علاقية");

    const parsedBulk = parseBulkOrderText("قات صوطي درجة أولى, 4, علاقية, 5000", {
      formConfig: DEFAULT_TENANT_FORM_CONFIG,
    });
    assert.equal(parsedBulk.validRowsCount, 1);
    assert.equal(parsedBulk.rows[0]?.unitCode, "QAT_BUNCH");
    assert.equal(parsedBulk.rows[0]?.unitLabel, "علاقية");

    const catalogBoard = fs.readFileSync(path.join(ROOT, "src/lib/clientPortal/catalogBoard.ts"), "utf8");
    const parserSrc = fs.readFileSync(path.join(ROOT, "src/lib/clientPortal/bulkRequestParser.ts"), "utf8");
    assert.equal(catalogBoard.includes("علاقية قات"), false);
    assert.equal(parserSrc.includes("علاقية قات"), false);
  });
});
