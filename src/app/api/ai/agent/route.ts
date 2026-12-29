import { NextRequest, NextResponse } from "next/server";
import { withTenantRoute } from "@/lib/prisma";
import { withIdempotency } from "@/lib/idempotencyGuard";
import { getActiveTenantId, getActiveTenantSlug } from "@/lib/tenant/tenantContext";
import { authorizeApiAction } from "@/lib/apiHelpers";
import {
  signConfirmationCard,
  verifyAndConsumeConfirmationCard,
} from "@/lib/ai/confirmationToken";
import { getBootstrapState } from "@/lib/serverBootstrap";
import {
  UAS_AGENT_TOOL_SCHEMAS,
  type ConfirmationPreviewCard,
  type UasAgentToolName,
  type UasWorkspaceContext,
} from "@/lib/ai/uasAgentTools";
import {
  DEFAULT_GEMINI_FAST_MODEL,
  DEFAULT_GEMINI_REASONING_MODEL,
  runGeminiCopilotAgent,
} from "@/lib/ai/geminiCopilotEngine";
import {
  buildServerAgentContext,
  executeConfirmedAiAction,
} from "@/lib/ai/agentServerExecutor";
import {
  isDialectLearningConfigEntry,
  isDialectTermMemoryEntry,
  normalizeMemoryTenantSlug,
} from "@/lib/ai/copilotMemoryTypes";
import {
  getUserDialectLearningEnabled,
  recordMemoryUsage,
  retrieveServerCopilotMemories,
} from "@/lib/ai/copilotMemoryStore";
import { learnFromCopilotTurn } from "@/lib/ai/copilotLearner";
import { getActiveTenantSectorConfig } from "@/lib/agriculture/sectorWorkspaceServer";
import {
  normalizeAccentId,
  resolveServerContextEnvelope,
  type QatSubagentId,
  type UnifiedExecutionTrace,
} from "@/lib/ai/contextEnvelope";
import {
  buildContextGroundedChips,
  buildTeacherWalkthrough,
  classifyQatSubagent,
  isTeacherWalkthroughPrompt,
  QAT_SUBAGENTS,
} from "@/lib/ai/teacherSubagent";

export const dynamic = "force-dynamic";

export const GET = withTenantRoute(async function GET(req: NextRequest) {
  try {
    const auth = await authorizeApiAction({}, req, { action: "view" });
    if (!auth.ok) return auth.response;

    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
    return NextResponse.json({
      success: true,
      agent: "UAS Enterprise Bilingual Voice + Text Reasoning ERP Copilot",
      geminiEnabled: geminiConfigured,
      models: {
        fast: process.env.UAS_GEMINI_FAST_MODEL || DEFAULT_GEMINI_FAST_MODEL,
        reasoning: process.env.UAS_GEMINI_REASONING_MODEL || DEFAULT_GEMINI_REASONING_MODEL,
      },
      tiers: geminiConfigured
        ? ["gemini_4_argon", "gemini_3_8_flash", "tier2_local_ollama", "tier3_offline_deterministic"]
        : ["tier2_local_ollama", "tier3_offline_deterministic"],
      confirmationGate: "MANDATORY_FOR_ALL_FINANCIAL_WRITES",
      tools: UAS_AGENT_TOOL_SCHEMAS,
    });
  } catch (err: unknown) {
    console.error("GET /api/ai/agent error:", err);
    return NextResponse.json(
      { success: false, error: "تعذر تحميل بيانات المساعد الذكي / Failed to load AI agent metadata" },
      { status: 500 }
    );
  }
});

export const POST = withTenantRoute(async function POST(req: NextRequest) {
  return withIdempotency(req, async (r) => {
  try {
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    const auth = await authorizeApiAction(body, r, {});
    if (!auth.ok) return auth.response;
    const actor = auth.actor;
    const lang = body.lang === "en" || body.lang === "ar" ? body.lang : undefined;

    const serverTenantSlug = normalizeMemoryTenantSlug(
      getActiveTenantSlug() || getActiveTenantId() || "default"
    );

    // 1. Handle explicit user confirmation click ("تأكيد وترحيل / Confirm & Execute")
    // QAT-HIGH-023: Verify server-signed, user/tenant-bound, single-use confirmation token!
    if (body.confirmAction && typeof body.confirmAction === "object") {
      const card = body.confirmAction as ConfirmationPreviewCard;
      const rawToken =
        typeof body.confirmationToken === "string"
          ? body.confirmationToken
          : typeof (card as unknown as Record<string, unknown>).confirmationToken === "string"
          ? String((card as unknown as Record<string, unknown>).confirmationToken)
          : null;
      const tokenCheck = verifyAndConsumeConfirmationCard(
        card,
        rawToken,
        actor.userId || "",
        serverTenantSlug
      );
      if (!tokenCheck.ok) {
        return NextResponse.json(
          {
            success: false,
            code: tokenCheck.error,
            error: "⛔ بطاقة التأكيد غير صالحة أو منتهية أو تم استخدامها مسبقاً / Invalid or replayed confirmation card.",
          },
          { status: 403 }
        );
      }
      const execRes = await executeConfirmedAiAction({
        confirmationCard: card,
        actor,
        tenantSlug: serverTenantSlug,
      });

      const state = execRes.ok ? await getBootstrapState() : undefined;
      return NextResponse.json(
        {
          success: execRes.ok,
          confirmedExecution: true,
          ...execRes,
          reply: lang === "en" ? execRes.summaryEn : execRes.summaryAr,
          state,
        },
        { status: execRes.status }
      );
    }

    // 2. Normal reasoning & tool execution
    const prompt = String(body.prompt ?? body.query ?? body.message ?? "").trim();
    const serverCtx = await buildServerAgentContext(actor, lang);
    const workspaceContext =
      body.workspaceContext && typeof body.workspaceContext === "object"
        ? (body.workspaceContext as UasWorkspaceContext)
        : undefined;

    const explicitTool =
      body.explicitTool && typeof body.explicitTool === "object"
        ? (body.explicitTool as { toolName: UasAgentToolName; args: Record<string, unknown> })
        : undefined;

    const conversationHistory = Array.isArray(body.conversationHistory)
      ? (body.conversationHistory as Array<{ role: "user" | "assistant"; text: string }>)
      : undefined;

    const imageAttachmentRaw =
      body.imageAttachment && typeof body.imageAttachment === "object"
        ? (body.imageAttachment as Record<string, unknown>)
        : null;
    const imageAttachment =
      imageAttachmentRaw && typeof imageAttachmentRaw.imageBase64 === "string"
        ? {
            imageBase64: imageAttachmentRaw.imageBase64,
            mimeType: String(imageAttachmentRaw.mimeType ?? "image/jpeg"),
            fileName:
              typeof imageAttachmentRaw.fileName === "string"
                ? imageAttachmentRaw.fileName
                : undefined,
          }
        : undefined;

    const tenantSlug = serverTenantSlug;
    const accent = normalizeAccentId(body.voiceAccent ?? body.dialect ?? workspaceContext?.dialect ?? "ye-sanaani");
    const dialect: "yemeni" | "msa" = accent === "msa" ? "msa" : "yemeni";
    const teacherMode = body.teacherMode === true || body.subagent === "teacher_ai";
    const requestedSubagent =
      typeof body.subagent === "string" && body.subagent in QAT_SUBAGENTS
        ? (body.subagent as QatSubagentId)
        : undefined;

    const contextEnvelope = await resolveServerContextEnvelope(req, {
      route: workspaceContext?.activeTab ? `/${workspaceContext.activeTab}` : "/",
      screen: workspaceContext?.activeTab || "dashboard",
      locale: lang || "ar",
      dialect: accent,
      currency: workspaceContext?.currency || "YER",
    });

    const classification = classifyQatSubagent(
      prompt,
      contextEnvelope,
      teacherMode ? "teacher_ai" : requestedSubagent
    );
    const activeSubagent = classification.subagent;
    const subMeta = QAT_SUBAGENTS[activeSubagent];
    const baseChips = buildContextGroundedChips(contextEnvelope, accent);

    if (!explicitTool && !imageAttachment && (teacherMode || isTeacherWalkthroughPrompt(prompt))) {
      const teacherPlan = buildTeacherWalkthrough(prompt, contextEnvelope);
      return NextResponse.json({
        success: true,
        ok: true,
        tierUsed: "tier1_cloud_llm",
        modelUsed: lang === "en" ? "Teacher AI · Guided Co-Pilot" : "المعلم الذكي · مرشد تفاعلي",
        reply: lang === "en" ? teacherPlan.replyEn : teacherPlan.replyAr,
        replyAr: teacherPlan.replyAr,
        replyEn: teacherPlan.replyEn,
        requiresConfirmation: false,
        subagent: teacherPlan.subagent,
        subagentLabelAr: QAT_SUBAGENTS[teacherPlan.subagent].labelAr,
        subagentLabelEn: QAT_SUBAGENTS[teacherPlan.subagent].labelEn,
        followUpChips: teacherPlan.followUpChips.slice(0, 3),
        actionChips: teacherPlan.actionChips.slice(0, 3),
        executionTrace: teacherPlan.executionTrace,
        contextEnvelope,
      });
    }

    const dialectLearningEnabled =
      typeof body.dialectLearningEnabled === "boolean"
        ? body.dialectLearningEnabled
        : getUserDialectLearningEnabled({
            tenantSlug,
            userId: actor.userId,
          });

    const rawMemories = retrieveServerCopilotMemories({
      tenantSlug,
      userId: actor.userId,
      query: prompt || "قطفة علاقي مصروف مبيعات",
      activeTab: workspaceContext?.activeTab,
      limit: 10,
    });
    const activeMemories = rawMemories.filter((m) => {
      if (isDialectLearningConfigEntry(m)) return false;
      if (!dialectLearningEnabled && isDialectTermMemoryEntry(m)) return false;
      return true;
    });

    const sectorCfg = await getActiveTenantSectorConfig().catch(() => null);
    const agentResponse = await runGeminiCopilotAgent(prompt, {
      ...serverCtx,
      workspaceContext: {
        ...workspaceContext,
        tenantSlug,
        dialect,
        ...(sectorCfg
          ? {
              enabledAgricultureSectors: sectorCfg.enabledSectors,
              primaryAgricultureSector: sectorCfg.primarySector,
            }
          : {}),
      },
      explicitTool,
      conversationHistory,
      imageAttachment,
      memories: activeMemories,
      skipLocalLearning: true,
      enableLocalOllamaProbe: body.enableLocalOllamaProbe === true,
    });

    if (activeMemories.length > 0) {
      recordMemoryUsage({
        tenantSlug,
        memoryIds: activeMemories.map((m) => m.id),
      });
    }

    const editedDraftContext =
      typeof body.editedDraftContext === "string" ? body.editedDraftContext : undefined;
    const learnResult =
      prompt || editedDraftContext
        ? await learnFromCopilotTurn({
            prompt,
            assistantReply: agentResponse.reply,
            tenantSlug,
            userId: actor.userId ?? undefined,
            activeTab: workspaceContext?.activeTab,
            editedDraftContext,
            dialect,
            dialectLearningEnabled,
          })
        : { learnedEvents: [], forgottenEntries: [] };

    const executionTrace: UnifiedExecutionTrace = {
      intent: String(agentResponse.toolName || activeSubagent),
      subagent: activeSubagent,
      subagentLabelAr: subMeta.labelAr,
      subagentLabelEn: subMeta.labelEn,
      targetRouteOrModal: agentResponse.navigationTab
        ? `tab:${agentResponse.navigationTab}`
        : agentResponse.confirmationCard
        ? "modal:posting_confirmation_gate"
        : `tab:${contextEnvelope.activeScreen}`,
      parameters: {
        model: agentResponse.modelUsed || "erp_agent",
        accent,
        currency: contextEnvelope.currency,
        confirmationRequired: Boolean(agentResponse.confirmationCard),
      },
      safetyTier: agentResponse.confirmationCard
        ? "draft_with_confirmation_gate"
        : activeSubagent === "teacher_ai"
        ? "guided_walkthrough"
        : "read_only",
      identityScope: `${contextEnvelope.displayRoleEn} (${contextEnvelope.actorType})`,
      workspaceScope: `${contextEnvelope.workspaceLabel} · ${contextEnvelope.activeScreen}`,
    };

    const signedConfirmationToken =
      agentResponse.confirmationCard && actor.userId
        ? signConfirmationCard(agentResponse.confirmationCard, actor.userId, serverTenantSlug)
        : undefined;

    return NextResponse.json({
      success: true,
      ...agentResponse,
      ...(signedConfirmationToken
        ? {
            confirmationToken: signedConfirmationToken,
            confirmationCard: {
              ...agentResponse.confirmationCard,
              confirmationToken: signedConfirmationToken,
            },
          }
        : {}),
      subagent: activeSubagent,
      subagentLabelAr: subMeta.labelAr,
      subagentLabelEn: subMeta.labelEn,
      followUpChips: baseChips.followUpChips.slice(0, 3),
      actionChips: baseChips.actionChips.slice(0, 3),
      executionTrace,
      contextEnvelope,
      ...(learnResult.learnedEvents.length > 0
        ? { learnedEvents: learnResult.learnedEvents }
        : {}),
      ...(learnResult.forgottenEntries.length > 0
        ? { forgottenEntries: learnResult.forgottenEntries }
        : {}),
      ...(activeMemories.length > 0 ? { appliedMemoriesCount: activeMemories.length } : {}),
    });
  } catch (err: unknown) {
    console.error("POST /api/ai/agent error:", err);
    return NextResponse.json(
      {
        success: false,
        error: "تعذر تنفيذ طلب المساعد الذكي / Failed to process AI Copilot request",
      },
      { status: 500 }
    );
  }
  });
});
