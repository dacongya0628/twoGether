import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalPosition } from "@tauri-apps/api/window";

/** Current window handle. */
export function currentWindow() {
  return getCurrentWindow();
}

/** Enable or disable mouse click-through on the pet window. */
export async function setClickThrough(enabled: boolean): Promise<void> {
  await getCurrentWindow().setIgnoreCursorEvents(enabled);
}

/** Keep the current window above others. */
export async function setAlwaysOnTop(enabled: boolean): Promise<void> {
  await getCurrentWindow().setAlwaysOnTop(enabled);
}

/** Start native window drag. */
export async function startWindowDrag(): Promise<void> {
  await getCurrentWindow().startDragging();
}

/** Move current window to logical coordinates. */
export async function setWindowPosition(x: number, y: number): Promise<void> {
  await getCurrentWindow().setPosition(new LogicalPosition(x, y));
}

/** Read current outer position. */
export async function getWindowPosition(): Promise<{ x: number; y: number }> {
  const pos = await getCurrentWindow().outerPosition();
  const factor = await getCurrentWindow().scaleFactor();
  return {
    x: pos.x / factor,
    y: pos.y / factor,
  };
}

/** Show and focus the control panel window. */
export async function openPanelWindow(): Promise<void> {
  await invoke("open_panel");
}

/** Show or hide the pet window by label. */
export async function setPetVisible(visible: boolean): Promise<void> {
  await invoke("set_pet_visible", { visible });
}
