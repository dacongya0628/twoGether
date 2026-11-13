import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow, LogicalPosition, LogicalSize } from "@tauri-apps/api/window";

/** Current window handle. */
export function currentWindow() {
  return getCurrentWindow();
}

/** Enable or disable mouse click-through on the pet window. */
export async function setClickThrough(enabled: boolean): Promise<void> {
  await getCurrentWindow().setIgnoreCursorEvents(enabled);
}

/** Let transparent space around the pet pass mouse input to other windows. */
export async function setPetHitRegions(regions: Array<{
  x: number;
  y: number;
  width: number;
  height: number;
}>): Promise<void> {
  await invoke("set_pet_hit_regions", { regions });
}

/** Resize around the pet's bottom center when its display scale changes. */
export async function setPetWindowScale(scale: number, baseHeight = 380): Promise<void> {
  const win = getCurrentWindow();
  const factor = await win.scaleFactor();
  const [position, size] = await Promise.all([win.outerPosition(), win.outerSize()]);
  const width = Math.ceil(320 * scale);
  const height = Math.ceil(baseHeight * scale);
  await win.setSize(new LogicalSize(width, height));
  await win.setPosition(new LogicalPosition(
    (position.x + (size.width - width * factor) / 2) / factor,
    (position.y + size.height - height * factor) / factor,
  ));
}

/** Keep the current window above others. */
export async function setAlwaysOnTop(enabled: boolean): Promise<void> {
  await getCurrentWindow().setAlwaysOnTop(enabled);
}

/** Move the pet directly so Windows does not preview its full window bounds. */
export function startWindowDrag(event: PointerEvent): Promise<boolean> {
  const target = event.currentTarget as HTMLElement;
  const pointerId = event.pointerId;
  const startX = event.screenX;
  const startY = event.screenY;
  const origin = getWindowPosition();
  let dragged = false;
  let lastDx = 0;
  let lastDy = 0;
  let pendingMove = Promise.resolve();
  target.setPointerCapture(pointerId);

  return new Promise((resolve, reject) => {
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      const dx = moveEvent.screenX - startX;
      const dy = moveEvent.screenY - startY;
      if (!dragged && Math.abs(dx) <= 4 && Math.abs(dy) <= 4) return;
      if (dx === lastDx && dy === lastDy) return;
      dragged = true;
      lastDx = dx;
      lastDy = dy;
      pendingMove = pendingMove.then(async () => {
        const pos = await origin;
        await setWindowPosition(pos.x + dx, pos.y + dy);
      });
    };

    const onEnd = async (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointerId) return;
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onEnd);
      target.removeEventListener("pointercancel", onEnd);
      try {
        await pendingMove;
        resolve(dragged || endEvent.type === "pointercancel");
      } catch (error) {
        reject(error);
      }
    };

    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onEnd);
    target.addEventListener("pointercancel", onEnd);
  });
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
