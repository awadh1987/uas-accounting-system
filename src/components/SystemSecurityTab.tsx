"use client";

import type { ComponentProps } from "react";
import { SystemTab } from "@/components/tabs/SystemTab";

export { SystemTab as SystemSecurityTab, SystemTab };
export default function SystemSecurityTabDefault(props: ComponentProps<typeof SystemTab>) {
  return <SystemTab {...props} />;
}

