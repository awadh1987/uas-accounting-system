import { notFound } from "next/navigation";
import { ClientPortalApp } from "@/components/client-portal/ClientPortalApp";
import { CLIENT_PORTAL_ROUTE_SECTIONS } from "@/lib/clientPortal/portalRoutes";

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(CLIENT_PORTAL_ROUTE_SECTIONS).map((section) => ({ section }));
}

/** Dedicated sub-paths: /client/portal/harvest, /commercial, /inbound-outbound, /payments, /requests, /threads, ... */
export default async function ClientPortalSectionPage({
  params,
}: {
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const routeDef = CLIENT_PORTAL_ROUTE_SECTIONS[section];
  if (!routeDef) notFound();
  return (
    <ClientPortalApp
      initialPortalSection={routeDef.tab}
      initialSector={routeDef.sector}
      initialStmtTab={routeDef.stmtTab}
    />
  );
}
