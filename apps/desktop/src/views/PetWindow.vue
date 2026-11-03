<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import CharacterView from "../character/CharacterView.vue";
import { getAction, type ActionId } from "../character/animations";
import {
  getWindowPosition,
  openPanelWindow,
  setClickThrough,
  setWindowPosition,
  startWindowDrag,
} from "../desktop/window";
import { loadPetState, savePetState } from "../desktop/storage";
import { onAction, onClickThrough, onScale } from "../desktop/events";

const action = ref<ActionId>("idle");
const scale = ref(1);
let actionTimer: number | undefined;
const unsubscribers: Array<() => void> = [];

function playAction(next: ActionId) {
  if (actionTimer) {
    window.clearTimeout(actionTimer);
    actionTimer = undefined;
  }
  action.value = next;
  const config = getAction(next);
  if (!config.loop && config.durationMs > 0) {
    actionTimer = window.setTimeout(() => {
      action.value = "idle";
    }, config.durationMs);
  }
}

async function persistPosition() {
  const pos = await getWindowPosition();
  await savePetState({ x: pos.x, y: pos.y, scale: scale.value });
}

onMounted(async () => {
  const state = await loadPetState();
  scale.value = state.scale;
  await setWindowPosition(state.x, state.y);
  await setClickThrough(state.clickThrough);

  unsubscribers.push(await onAction(playAction));
  unsubscribers.push(
    await onScale(async (nextScale) => {
      scale.value = nextScale;
      await savePetState({ scale: nextScale });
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
  window.removeEventListener("mouseup", persistPosition);
  unsubscribers.forEach((fn) => fn());
});
</script>

<template>
  <div class="pet-root">
    <CharacterView
      :action="action"
      :scale="scale"
      @drag-start="startWindowDrag"
      @open-panel="openPanelWindow"
    />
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
</style>
