import { NextRequest, NextResponse } from "next/server";
import { getBootstrapState } from "@/lib/serverBootstrap";
import { withTenantRoute } from "@/lib/prisma";
import { resolveVerifiedActor } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0",
};

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const actor = await resolveVerifiedActor({}, req).catch(() => null);
    const isVerified = Boolean(actor?.authenticated && actor.sessionVerified && actor.user);
    const state = await getBootstrapState();

    if (!isVerified || !actor?.user) {
      // Unauthenticated bootstrap returns ONLY public branding/shell defaults — never PII, users, or ledger data.
      return NextResponse.json(
        {
          authenticated: false,
          enterpriseProfile: state.enterpriseProfile,
          settings: {
            orgName: state.settings.orgName,
            logoText: state.settings.logoText,
            defaultLang: state.settings.defaultLang,
            defaultTheme: state.settings.defaultTheme,
            defaultCurrency: state.settings.defaultCurrency,
          },
          exchangeRates: [],
          treasuryAccounts: [],
          installments: [],
          inventoryBatches: [],
          lockedPeriods: [],
          auditLogs: [],
          users: [],
          projects: [],
          expenses: [],
          workers: [],
          sales: [],
        },
        { headers: NO_STORE_HEADERS }
      );
    }

    const sessionUser = state.users.find((u) => u.id === actor.user!.id) || actor.user;
    return NextResponse.json(
      {
        ...state,
        authenticated: true,
        sessionUser,
        mustChangePassword: Boolean(sessionUser.mustChangePassword),
      },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    console.error("GET /api/bootstrap failed:", error);
    return NextResponse.json(
      { error: "Failed to load UAS state" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
});
