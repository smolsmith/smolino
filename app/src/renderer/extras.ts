// What the paid edition adds to the settings page (contract F1, docs/decisions/0012). The page
// imports "#page-extras" (app/package.json "imports"): extras-none.tsx in the free edition,
// pro/extras.tsx with the "smolino-pro" condition (vite.config.ts, --mode pro). Types only.
import type { JSX } from "react";
import type { AppState, UpdateCheck } from "../shared/api.ts";
import type { Kind, Result, Writing } from "./pages/firmware-parts.tsx";

// A page of the side list, shown before the page with the id `before`.
export interface ExtraPage { id: string; before: string; label(): string; view(s: AppState): JSX.Element }
export interface UpdateCardProps { check: UpdateCheck | null; writing: Writing; result: Result; start(kind: Kind): void }

export interface PageExtras {
  brand: string;                  // the product's name at the top of the side list
  pages: readonly ExtraPage[];
  // Cards under the board page's own (null: none).
  BoardCards: ((p: { state: AppState }) => JSX.Element | null) | null;
  // The firmware page's update card; null: the free edition's comparison card (FirmwarePage.tsx).
  UpdateCard: ((p: UpdateCardProps) => JSX.Element) | null;
  // Contract F2: the page shown alone while AppState.gate is locked (null: none), and cards
  // under the general page's own (null: none).
  Gate: ((p: { state: AppState }) => JSX.Element) | null;
  GeneralCards: ((p: { state: AppState }) => JSX.Element | null) | null;
}
