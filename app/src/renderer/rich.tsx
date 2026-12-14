// Contract I18N: a catalog message with parts that are not plain text (a <code> file name, a
// <strong> word). The message's {name} placeholders are replaced by the nodes given; the rest
// stays text. Placeholders without a node are left for the catalog test to see.
import { Fragment, type ReactNode } from "react";
import { t, type AppKey } from "../shared/i18n/index.ts";

export function rich(key: AppKey, nodes: Record<string, ReactNode>): ReactNode {
  const parts = t(key).split(/\{(\w+)\}/);
  return parts.map((p, i) => (i % 2 === 1 && p in nodes ? <Fragment key={i}>{nodes[p]}</Fragment> : i % 2 === 1 ? `{${p}}` : p));
}
