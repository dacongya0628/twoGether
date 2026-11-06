import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ActionId } from "../character/animations";

export const EVENT_ACTION = "twogether://character/action";
export const EVENT_SCALE = "twogether://character/scale";
export const EVENT_FPS = "twogether://character/fps";
export const EVENT_CLICK_THROUGH = "twogether://pet/click-through";
export const EVENT_OPEN_PANEL = "twogether://panel/open";

/** Broadcast a character action to all windows. */
export async function emitAction(actionId: ActionId): Promise<void> {
  await emit(EVENT_ACTION, { actionId });
}

/** Broadcast character scale. */
export async function emitScale(scale: number): Promise<void> {
  await emit(EVENT_SCALE, { scale });
}

/** Broadcast animation FPS. */
export async function emitFps(fps: number): Promise<void> {
  await emit(EVENT_FPS, { fps });
}

/** Broadcast click-through toggle for the pet window. */
export async function emitClickThrough(enabled: boolean): Promise<void> {
  await emit(EVENT_CLICK_THROUGH, { enabled });
}

export async function onAction(
  handler: (actionId: ActionId) => void,
): Promise<UnlistenFn> {
  return listen<{ actionId: ActionId }>(EVENT_ACTION, (event) => {
    handler(event.payload.actionId);
  });
}

export async function onScale(handler: (scale: number) => void): Promise<UnlistenFn> {
  return listen<{ scale: number }>(EVENT_SCALE, (event) => {
    handler(event.payload.scale);
  });
}

export async function onFps(handler: (fps: number) => void): Promise<UnlistenFn> {
  return listen<{ fps: number }>(EVENT_FPS, (event) => {
    handler(event.payload.fps);
  });
}

export async function onClickThrough(
  handler: (enabled: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ enabled: boolean }>(EVENT_CLICK_THROUGH, (event) => {
    handler(event.payload.enabled);
  });
}
