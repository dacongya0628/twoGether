import { emit, listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { ActionId, CharacterId } from "../character/animations";
import type { ReminderSettings } from "./reminders";

export const EVENT_ACTION = "twogether://character/action";
export const EVENT_CHARACTER = "twogether://character/select";
export const EVENT_SCALE = "twogether://character/scale";
export const EVENT_PLAYBACK_SPEED = "twogether://character/playback-speed";
export const EVENT_CLICK_THROUGH = "twogether://pet/click-through";
export const EVENT_ALWAYS_ON_TOP = "twogether://pet/always-on-top";
export const EVENT_REMINDERS = "twogether://pet/reminders";
export const EVENT_INBOX_MAIL = "twogether://pet/inbox-mail";
export const EVENT_OWNER_NAME = "twogether://character/owner-name";

/** Broadcast a character action to all windows. */
export async function emitAction(actionId: ActionId): Promise<void> {
  await emit(EVENT_ACTION, { actionId });
}

/** Broadcast the selected character to the pet window. */
export async function emitCharacter(characterId: CharacterId): Promise<void> {
  await emit(EVENT_CHARACTER, { characterId });
}

/** Broadcast character scale. */
export async function emitScale(scale: number): Promise<void> {
  await emit(EVENT_SCALE, { scale });
}

/** Broadcast global playback speed percent. */
export async function emitPlaybackSpeed(playbackSpeed: number): Promise<void> {
  await emit(EVENT_PLAYBACK_SPEED, { playbackSpeed });
}

/** Broadcast click-through toggle for the pet window. */
export async function emitClickThrough(enabled: boolean): Promise<void> {
  await emit(EVENT_CLICK_THROUGH, { enabled });
}

/** Broadcast always-on-top toggle for the pet window. */
export async function emitAlwaysOnTop(enabled: boolean): Promise<void> {
  await emit(EVENT_ALWAYS_ON_TOP, { enabled });
}

/** Broadcast reminder settings update to the pet window. */
export async function emitReminders(reminders: ReminderSettings): Promise<void> {
  await emit(EVENT_REMINDERS, { reminders });
}

/** Notify panel/pet that today's inbox mail changed. */
export async function emitInboxMail(totalToday: number): Promise<void> {
  await emit(EVENT_INBOX_MAIL, { totalToday });
}

export async function onAction(
  handler: (actionId: ActionId) => void,
): Promise<UnlistenFn> {
  return listen<{ actionId: ActionId }>(EVENT_ACTION, (event) => {
    handler(event.payload.actionId);
  });
}

/** Listen for character selection changes. */
export async function onCharacter(handler: (characterId: CharacterId) => void): Promise<UnlistenFn> {
  return listen<{ characterId: CharacterId }>(EVENT_CHARACTER, (event) => {
    handler(event.payload.characterId);
  });
}

export async function onScale(handler: (scale: number) => void): Promise<UnlistenFn> {
  return listen<{ scale: number }>(EVENT_SCALE, (event) => {
    handler(event.payload.scale);
  });
}

export async function onPlaybackSpeed(handler: (playbackSpeed: number) => void): Promise<UnlistenFn> {
  return listen<{ playbackSpeed: number }>(EVENT_PLAYBACK_SPEED, (event) => {
    handler(event.payload.playbackSpeed);
  });
}

export async function onClickThrough(
  handler: (enabled: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ enabled: boolean }>(EVENT_CLICK_THROUGH, (event) => {
    handler(event.payload.enabled);
  });
}

export async function onAlwaysOnTop(
  handler: (enabled: boolean) => void,
): Promise<UnlistenFn> {
  return listen<{ enabled: boolean }>(EVENT_ALWAYS_ON_TOP, (event) => {
    handler(event.payload.enabled);
  });
}

export async function onReminders(
  handler: (reminders: ReminderSettings) => void,
): Promise<UnlistenFn> {
  return listen<{ reminders: ReminderSettings }>(EVENT_REMINDERS, (event) => {
    handler(event.payload.reminders);
  });
}

export async function onInboxMail(
  handler: (totalToday: number) => void,
): Promise<UnlistenFn> {
  return listen<{ totalToday: number }>(EVENT_INBOX_MAIL, (event) => {
    handler(event.payload.totalToday);
  });
}
