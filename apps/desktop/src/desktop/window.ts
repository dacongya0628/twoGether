import { invoke } from "@tauri-apps/api/core";
import { availableMonitors, getCurrentWindow, LogicalPosition, LogicalSize, PhysicalPosition, primaryMonitor } from "@tauri-apps/api/window";

type Point = { x: number; y: number };
type Bounds = { left: number; top: number; right: number; bottom: number };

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

/** Compare visible character area when choosing a destination screen. */
function overlap(a: Bounds, b: Bounds): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
    * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
}

/** Move only as far as needed to fit the character inside one work-area axis. */
function fitAxis(start: number, end: number, min: number, max: number): number {
  // If it cannot fit, center the character on this axis to keep its body visible.
  if (end - start > max - min) return Math.round((min + max - start - end) / 2);
  return Math.max(min - start, Math.min(0, max - end));
}

/** Wait for the native client and WebView viewport to agree after an asynchronous move/resize. */
async function settledClient() {
  const win = getCurrentWindow();
  let previous = "";
  for (let attempt = 0; attempt < 12; attempt++) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
    const [origin, size, factor] = await Promise.all([win.innerPosition(), win.innerSize(), win.scaleFactor()]);
    const ratio = window.devicePixelRatio;
    const key = `${origin.x},${origin.y},${size.width},${size.height},${factor},${ratio}`;
    const consistent = factor === ratio
      && Math.abs(window.innerWidth * ratio - size.width) <= Math.max(1, ratio)
      && Math.abs(window.innerHeight * ratio - size.height) <= Math.max(1, ratio);
    if (consistent && key === previous) {
      return { origin, size, factor, ratio };
    }
    previous = consistent ? key : "";
  }
  return undefined;
}

/** Restore the final outer origin and correct the rendered character, not the transparent window. */
export async function placePetAtStartup(
  character: HTMLElement,
  scale: number,
  baseHeight: number,
  savedPosition?: Point,
): Promise<void> {
  const win = getCurrentWindow();
  const restoredPosition = savedPosition ?? await win.outerPosition();
  const logicalSize = new LogicalSize(Math.ceil(320 * scale), Math.ceil(baseHeight * scale));
  await win.setSize(logicalSize);
  await win.setPosition(new PhysicalPosition(restoredPosition.x, restoredPosition.y));

  /** Reconcile the destination DPI before measuring the character. */
  async function settleAfterMove(position: Point) {
    let client = await settledClient();
    if (client && (Math.abs(client.size.width - logicalSize.width * client.factor) > 1
      || Math.abs(client.size.height - logicalSize.height * client.factor) > 1)) {
      // DPI changed during the move. Resize at the destination without shifting the restore point.
      await win.setSize(logicalSize);
      await win.setPosition(new PhysicalPosition(position.x, position.y));
      client = await settledClient();
    }
    return client;
  }

  const [monitors, primary] = await Promise.all([availableMonitors(), primaryMonitor()]);
  const toBounds = ({ workArea: { position, size } }: (typeof monitors)[number]): Bounds => ({
    left: position.x,
    top: position.y,
    right: position.x + size.width,
    bottom: position.y + size.height,
  });
  const usable = (area: Bounds) => area.right > area.left && area.bottom > area.top;
  const areas = monitors.map(toBounds).filter(usable);
  const primaryArea = primary && toBounds(primary);
  let client = await settleAfterMove(restoredPosition);
  // DPI may settle after the first timeout. Retry sampling without restoring the position again.
  if (!client) client = await settleAfterMove(restoredPosition);

  // One more measurement is enough to account for a move across different DPIs.
  for (let pass = 0; pass < 2 && client && character.isConnected; pass++) {
    const rect = character.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const { origin, ratio } = client;
    const bounds: Bounds = {
      left: origin.x + Math.floor(rect.left * ratio),
      top: origin.y + Math.floor(rect.top * ratio),
      right: origin.x + Math.ceil(rect.right * ratio),
      bottom: origin.y + Math.ceil(rect.bottom * ratio),
    };
    let target = primaryArea && usable(primaryArea) ? primaryArea : areas[0];
    let bestOverlap = 0;
    for (const area of areas) {
      if (bounds.left >= area.left && bounds.right <= area.right
        && bounds.top >= area.top && bounds.bottom <= area.bottom) return;
      const areaOverlap = overlap(bounds, area);
      if (areaOverlap > bestOverlap) {
        bestOverlap = areaOverlap;
        target = area;
      }
    }
    if (!target) return;
    const dx = fitAxis(bounds.left, bounds.right, target.left, target.right);
    const dy = fitAxis(bounds.top, bounds.bottom, target.top, target.bottom);
    if (!dx && !dy) return;
    const outer = await win.outerPosition();
    const position = new PhysicalPosition(outer.x + dx, outer.y + dy);
    await win.setPosition(position);
    client = await settleAfterMove(position);
  }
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

/** Read current outer position in both coordinate systems from the same origin. */
export async function getWindowPlacement() {
  const win = getCurrentWindow();
  const pos = await win.outerPosition();
  const factor = await win.scaleFactor();
  return { x: pos.x / factor, y: pos.y / factor, physicalPosition: { x: pos.x, y: pos.y } };
}

/** Read current outer position. */
export async function getWindowPosition(): Promise<Point> {
  const { x, y } = await getWindowPlacement();
  return { x, y };
}

/** Show and focus the control panel window. */
export async function openPanelWindow(): Promise<void> {
  await invoke("open_panel");
}

/** Show or hide the pet window by label. */
export async function setPetVisible(visible: boolean): Promise<void> {
  await invoke("set_pet_visible", { visible });
}
