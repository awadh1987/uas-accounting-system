import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import {
  processInboundCollectionWebhook,
  type InboundWebhookInput,
} from "@/lib/treasury/bankWalletGateway";

export const POST = withTenantRoute(async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  try {
    const { provider } = await params;
    const rawBody = await req.text();
    const parsed = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    const payload: InboundWebhookInput["payload"] = {
      eventId: typeof parsed.eventId === "string" ? parsed.eventId : undefined,
      referenceId: typeof parsed.referenceId === "string" ? parsed.referenceId : undefined,
      customerPhone: typeof parsed.customerPhone === "string" ? parsed.customerPhone : undefined,
      customerCode: typeof parsed.customerCode === "string" ? parsed.customerCode : undefined,
      invoiceNumber: typeof parsed.invoiceNumber === "string" ? parsed.invoiceNumber : undefined,
      amount: Number(parsed.amount),
      currency: typeof parsed.currency === "string" ? parsed.currency : undefined,
      treasuryAccountId:
        typeof parsed.treasuryAccountId === "string" ? parsed.treasuryAccountId : undefined,
      notes: typeof parsed.notes === "string" ? parsed.notes : undefined,
    };
    const signature =
      req.headers.get("x-gateway-signature") ||
      req.headers.get("x-webhook-signature") ||
      req.headers.get("x-signature") ||
      req.headers.get("authorization");

    const result = await processInboundCollectionWebhook({
      provider: provider.toUpperCase(),
      payload,
      rawBody,
      signatureHeader: signature,
      requireSignature: true,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "WEBHOOK_PROCESSING_FAILED";
    const status = msg.includes("WEBHOOK_SECRET_NOT_CONFIGURED")
      ? 503
      : msg.includes("INVALID_WEBHOOK_SIGNATURE")
      ? 401
      : msg.includes("UNKNOWN_WEBHOOK_PROVIDER_TREASURY")
      ? 404
      : 400;
    return NextResponse.json(
      {
        ok: false,
        error: msg,
      },
      { status }
    );
  }
});
