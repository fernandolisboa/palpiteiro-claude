"use client";

import { useEffect } from "react";

import { installFocusKeeper } from "@/lib/client/focus-keeper";

/** Liga o guardião de foco (ADR 0076) uma vez, no layout raiz. */
export function FocusKeeper() {
  useEffect(() => installFocusKeeper(document), []);
  return null;
}
