<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { getAction, type ActionId } from "./animations";

const props = defineProps<{
  action: ActionId;
  scale: number;
}>();

const emit = defineEmits<{
  dragStart: [];
  openPanel: [];
}>();

const currentFrame = ref(getAction(props.action).frames[0]);
let frameIndex = 0;
let timer: number | undefined;

function play(actionId: ActionId) {
  if (timer) {
    window.clearInterval(timer);
    timer = undefined;
  }
  const config = getAction(actionId);
  frameIndex = 0;
  currentFrame.value = config.frames[0];

  if (config.frames.length <= 1) return;

  const intervalMs = Math.max(40, Math.round(1000 / config.fps));
  timer = window.setInterval(() => {
    frameIndex = (frameIndex + 1) % config.frames.length;
    currentFrame.value = config.frames[frameIndex];
  }, intervalMs);
}

watch(
  () => props.action,
  (actionId) => play(actionId),
  { immediate: true },
);

onMounted(() => play(props.action));

onUnmounted(() => {
  if (timer) window.clearInterval(timer);
});

/** Only start window drag after a small move so dblclick can fire. */
function onMouseDown(event: MouseEvent) {
  if (event.button !== 0) return;
  const startX = event.screenX;
  const startY = event.screenY;
  let dragging = false;

  const onMove = (moveEvent: MouseEvent) => {
    if (dragging) return;
    const dx = Math.abs(moveEvent.screenX - startX);
    const dy = Math.abs(moveEvent.screenY - startY);
    if (dx > 4 || dy > 4) {
      dragging = true;
      cleanup();
      emit("dragStart");
    }
  };

  const cleanup = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", cleanup);
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", cleanup);
}
</script>

<template>
  <div
    class="stage"
    :style="{ transform: `scale(${scale})` }"
    @mousedown.left="onMouseDown"
    @dblclick.stop.prevent="emit('openPanel')"
    @contextmenu.prevent="emit('openPanel')"
  >
    <img class="sprite" :src="currentFrame" alt="character" draggable="false" />
  </div>
</template>

<style scoped>
.stage {
  width: 180px;
  height: 240px;
  display: grid;
  place-items: end center;
  transform-origin: center bottom;
  cursor: grab;
  user-select: none;
}

.stage:active {
  cursor: grabbing;
}

.sprite {
  max-width: 180px;
  max-height: 240px;
  width: auto;
  height: auto;
  object-fit: contain;
  pointer-events: none;
  -webkit-user-drag: none;
}
</style>
