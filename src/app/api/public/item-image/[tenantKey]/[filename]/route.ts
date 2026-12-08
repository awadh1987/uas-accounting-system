import { NextRequest, NextResponse } from "next/server";
import {
  buildContentDispositionAttachment,
  readItemImageFile,
} from "@/lib/itemImageAssets";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantKey: string; filename: string }> }
) {
  const { tenantKey, filename } = await context.params;
  const found = readItemImageFile({ tenantKey, filename });
  if (!found) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const isDownload = req.nextUrl.searchParams.get("download") === "1";
  const requestedName = req.nextUrl.searchParams.get("name");

  const headers: Record<string, string> = {
    "Content-Type": found.mime,
    "Content-Length": String(found.bytes.length),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": isDownload
      ? "private, no-cache"
      : "public, max-age=86400, stale-while-revalidate=604800",
  };

  if (isDownload) {
    headers["Content-Disposition"] = buildContentDispositionAttachment(
      requestedName || filename,
      found.ext
    );
  }

  return new NextResponse(new Uint8Array(found.bytes), {
    status: 200,
    headers,
  });
}
