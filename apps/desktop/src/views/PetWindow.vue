<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import CharacterView from "../character/CharacterView.vue";
import { ACTIONS, getAction, type ActionId } from "../character/animations";
import {
  getWindowPosition,
  openPanelWindow,
  setClickThrough,
  setWindowPosition,
  startWindowDrag,
} from "../desktop/window";
import { ensureInboxCode, loadPetState, savePetState } from "../desktop/storage";
import { onAction, onClickThrough, onFps, onScale } from "../desktop/events";
import { createInboxCode, subscribeInbox } from "../desktop/inbox";

const action = ref<ActionId>("idle");
const scale = ref(1);
const fps = ref(12);
const menuOpen = ref(false);
const bubbleText = ref("");
let actionTimer: number | undefined;
let menuTimer: number | undefined;
let bubbleTimer: number | undefined;
let closeInbox: (() => void) | undefined;
const unsubscribers: Array<() => void> = [];

function playAction(next: ActionId) {
  if (actionTimer) {
    window.clearTimeout(actionTimer);
    actionTimer = undefined;
  }
  action.value = next;
  menuOpen.value = false;
  const config = getAction(next);
  if (!config.loop && config.frames.length > 0) {
    const durationMs = Math.ceil((config.frames.length / Math.max(1, fps.value)) * 1000);
    actionTimer = window.setTimeout(() => {
      action.value = "idle";
    }, durationMs);
  }
}

function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuTimer) {
    window.clearTimeout(menuTimer);
    menuTimer = undefined;
  }
  if (menuOpen.value) {
    menuTimer = window.setTimeout(() => {
      menuOpen.value = false;
    }, 5000);
  }
}

function onOrbClick(actionId: ActionId, event: MouseEvent) {
  event.stopPropagation();
  playAction(actionId);
}

/** Show a temporary speech bubble next to the character. */
function showBubble(text: string) {
  bubbleText.value = text;
  if (bubbleTimer) window.clearTimeout(bubbleTimer);
  bubbleTimer = window.setTimeout(() => {
    bubbleText.value = "";
  }, 8000);
}

async function persistPosition() {
  const pos = await getWindowPosition();
  await savePetState({ x: pos.x, y: pos.y, scale: scale.value });
}

onMounted(async () => {
  const state = await loadPetState();
  scale.value = state.scale;
  fps.value = state.fps ?? 12;
  await setWindowPosition(state.x, state.y);
  await setClickThrough(state.clickThrough);

  const inboxCode = await ensureInboxCode(createInboxCode);
  closeInbox = subscribeInbox(inboxCode, showBubble);

  unsubscribers.push(await onAction(playAction));
  unsubscribers.push(
    await onScale(async (nextScale) => {
      scale.value = nextScale;
      await savePetState({ scale: nextScale });
    }),
  );
  unsubscribers.push(
    await onFps(async (nextFps) => {
      fps.value = nextFps;
      await savePetState({ fps: nextFps });
    }),
  );
  unsubscribers.push(
    await onClickThrough(async (enabled) => {
      await setClickThrough(enabled);
      await savePetState({ clickThrough: enabled });
    }),
  );

  window.addEventListener("mouseup", persistPosition);
});

onUnmounted(() => {
  if (actionTimer) window.clearTimeout(actionTimer);
  if (menuTimer) window.clearTimeout(menuTimer);
  if (bubbleTimer) window.clearTimeout(bubbleTimer);
  closeInbox?.();
  window.removeEventListener("mouseup", persistPosition);
  unsubscribers.forEach((fn) => fn());
});
</script>

<template>
  <div class="pet-root" @mousedown.self="menuOpen = false">
    <div class="pet-stage">
      <div v-if="bubbleText" class="bubble">{{ bubbleText }}</div>

      <div v-if="menuOpen" class="orb-layer">
        <button
          v-for="item in ACTIONS"
          :key="item.actionId"
          type="button"
          class="orb"
          :class="{ active: action === item.actionId }"
          :title="item.label"
          @mousedown.stop
          @click="onOrbClick(item.actionId, $event)"
        >
          <span>{{ item.label.slice(0, 2) }}</span>
        </button>
      </div>

      <CharacterView
        :action="action"
        :scale="scale"
        :fps="fps"
        @drag-start="startWindowDrag"
        @select="toggleMenu"
        @open-panel="openPanelWindow"
      />
    </div>
  </div>
</template>

<style scoped>
.pet-root {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  display: grid;
  place-items: end center;
  background: transparent;
}

.pet-stage {
  position: relative;
  display: grid;
  place-items: end center;
}

.bubble {
  position: absolute;
  left: 50%;
  top: 0;
  transform: translate(-50%, -72px);
  z-index: 6;
  /* ~15 Chinese characters per line (em ≈ glyph width for CJK fonts). */
  max-width: 15em;
  padding: 10px 12px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.96);
  color: #1f2a37;
  font-size: 14px;
  line-height: 1.4;
  text-align: center;
  word-break: break-word;
  box-shadow: 0 6px 18px rgba(20, 40, 80, 0.22);
  pointer-events: none;
  box-sizing: border-box;
}

.bubble::after {
  content: "";
  position: absolute;
  left: 50%;
  bottom: -7px;
  width: 12px;
  height: 12px;
  margin-left: -6px;
  background: rgba(255, 255, 255, 0.96);
  transform: rotate(45deg);
  box-shadow: 2px 2px 4px rgba(20, 40, 80, 0.08);
}

/* Fixed row above head — same Y, evenly spaced, no overlap on body. */
.orb-layer {
  position: absolute;
  left: 50%;
  top: 0;
  transform: translate(-50%, -56px);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  z-index: 5;
  pointer-events: none;
}

.orb {
  pointer-events: auto;
  flex: 0 0 auto;
  width: 44px;
  height: 44px;
  border: 0;
  border-radius: 50%;
  background: rgba(47, 111, 237, 0.92);
  color: #fff;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(20, 40, 80, 0.28);
  display: grid;
  place-items: center;
}

.orb:hover {
  background: #245bd0;
}

.orb.active {
  background: #1f4fb8;
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.75), 0 4px 14px rgba(20, 40, 80, 0.28);
}

.orb span {
  pointer-events: none;
  line-height: 1;
}
</style>
