import fs from "node:fs";
import { NextRequest, NextResponse } from "next/server";
import {
  buildContentDispositionAttachment,
  resolveItemMediaFile,
} from "@/lib/itemImageAssets";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ tenantKey: string; filename: string }> }
) {
  const { tenantKey, filename } = await context.params;
  const loc = resolveItemMediaFile({ tenantKey, filename });
  if (!loc) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const isDownload = req.nextUrl.searchParams.get("download") === "1";
  const requestedName = req.nextUrl.searchParams.get("name");

  const baseHeaders: Record<string, string> = {
    "Content-Type": loc.mime,
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": isDownload
      ? "private, no-cache"
      : "public, max-age=86400, stale-while-revalidate=604800",
  };

  if (isDownload) {
    baseHeaders["Content-Disposition"] = buildContentDispositionAttachment(
      requestedName || filename,
      loc.ext
    );
  }

  const rangeHeader = req.headers.get("range");
  if (rangeHeader && !isDownload) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const total = loc.sizeBytes;
      let start = match[1] ? Number.parseInt(match[1], 10) : 0;
      let end = match[2] ? Number.parseInt(match[2], 10) : total - 1;
      if (!match[1] && match[2]) {
        const suffixLen = Number.parseInt(match[2], 10);
        start = Math.max(0, total - suffixLen);
        end = total - 1;
      }
      if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
        return new NextResponse(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${total}` },
        });
      }
      end = Math.min(end, total - 1);
      const chunkSize = end - start + 1;
      const fd = fs.openSync(loc.filePath, "r");
      try {
        const chunk = Buffer.alloc(chunkSize);
        fs.readSync(fd, chunk, 0, chunkSize, start);
        return new NextResponse(new Uint8Array(chunk), {
          status: 206,
          headers: {
            ...baseHeaders,
            "Content-Range": `bytes ${start}-${end}/${total}`,
            "Content-Length": String(chunkSize),
          },
        });
      } finally {
        fs.closeSync(fd);
      }
    }
  }

  const bytes = fs.readFileSync(loc.filePath);
  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(bytes.length),
    },
  });
}
