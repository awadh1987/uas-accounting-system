import { prisma } from "@/lib/prisma";
import {
  DEFAULT_CATEGORIES,
  DEFAULT_UOMS,
  DEFAULT_WAREHOUSES,
} from "@/lib/multiUnitInventoryEngine";

export async function ensureDefaultCategoriesSeeded() {
  const count = await prisma.itemCategory.count();
  if (count > 0) return;
  for (const c of DEFAULT_CATEGORIES) {
    await prisma.itemCategory.upsert({
      where: { code: c.code },
      update: {},
      create: c,
    });
  }
}

export async function ensureDefaultUomsSeeded() {
  const existing = await prisma.unitOfMeasure.findMany({ select: { code: true } });
  const existingCodes = new Set(existing.map((u) => u.code.toUpperCase()));
  for (const u of DEFAULT_UOMS) {
    if (!existingCodes.has(u.code.toUpperCase())) {
      await prisma.unitOfMeasure.upsert({
        where: { code: u.code },
        update: {},
        create: u,
      });
    }
  }
}

export async function ensureDefaultWarehousesSeeded() {
  const count = await prisma.warehouse.count();
  if (count > 0) return;
  for (const w of DEFAULT_WAREHOUSES) {
    await prisma.warehouse.upsert({
      where: { code: w.code },
      update: {},
      create: w,
    });
  }
}
