// The menu-bar icon and its menu: board, sessions, usage (read only), then the actions.
// The wording comes from shared/status-text.ts; this file only builds the menu.
import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from "electron";
import { join } from "node:path";
import type { AppState } from "../shared/api.ts";
import { trayRows } from "../shared/status-text.ts";

export interface TrayActions {
  openSettings(): void;
  board(action: "release" | "attach"): void;
  quit(): void;
}

export interface AppTray { update(state: AppState): void }

// Contract F1: what the paid edition adds (pro/tray-battery.ts): read-only lines under the
// board's, and the icon to show (the same object while it is the same picture).
export interface TrayExtras {
  rows(state: AppState): string[];
  image(state: AppState, icon: Electron.NativeImage): Electron.NativeImage;
}

export function createTray(actions: TrayActions, name: string, extra?: TrayExtras): AppTray {
  // "…Template.png": macOS tints it for the menu bar; the @2x file is picked up by name.
  const icon = nativeImage.createFromPath(join(import.meta.dirname, "..", "..", "assets", "trayTemplate.png"));
  icon.setTemplateImage(true);
  const tray = new Tray(icon);
  tray.setToolTip(name);
  let shown = "";
  let shownImage = icon;
  return {
    update(state) {
      // Contract F1: the paid edition's picture (the battery, contract BA3); a new one only
      // when it is another picture.
      const image = extra?.image(state, icon) ?? icon;
      if (image !== shownImage) {
        shownImage = image;
        tray.setImage(image);
      }
      const rows = trayRows(state, Date.now(), extra?.rows(state) ?? []);
      const key = JSON.stringify(rows);
      if (key === shown) return;          // an open menu is not rebuilt for nothing
      shown = key;
      tray.setContextMenu(Menu.buildFromTemplate(rows.map((r): MenuItemConstructorOptions => {
        if (r.separator) return { type: "separator" };
        const act = r.act;
        if (act === undefined) return { label: r.label, enabled: false };
        return {
          label: r.label, enabled: r.enabled,
          click: () => {
            if (act === "settings") actions.openSettings();
            else if (act === "quit") actions.quit();
            else actions.board(act);
          },
        };
      })));
    },
  };
}
