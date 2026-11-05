<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import {
  getAction,
  STAGE_HEIGHT,
  STAGE_WIDTH,
  type ActionId,
} from "./animations";

const props = defineProps<{
  action: ActionId;
  scale: number;
}>();

const emit = defineEmits<{
  dragStart: [];
  openPanel: [];
}>();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const imageCache = new Map<string, HTMLImageElement>();

let frameIndex = 0;
let rafId = 0;
let lastTs = 0;
let playingAction: ActionId = props.action;
let playingLoop = true;
let playingFrames: string[] = getAction(props.action).frames;
let frameDurationMs = 1000 / getAction(props.action).fps;

function loadImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached && cached.complete) return Promise.resolve(cached);

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      imageCache.set(src, img);
      resolve(img);
    };
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

async function preload(frames: string[]) {
  await Promise.all(frames.map((src) => loadImage(src)));
}

/** Same-size frames: always draw full-bleed at fixed integer rect. */
function drawFrame(src: string) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const img = imageCache.get(src);
  if (!img) return;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (canvas.width !== STAGE_WIDTH || canvas.height !== STAGE_HEIGHT) {
    canvas.width = STAGE_WIDTH;
    canvas.height = STAGE_HEIGHT;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
  ctx.drawImage(img, 0, 0, STAGE_WIDTH, STAGE_HEIGHT);
}

function stopLoop() {
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
}

function tick(ts: number) {
  if (!lastTs) lastTs = ts;
  const elapsed = ts - lastTs;

  if (elapsed >= frameDurationMs) {
    lastTs += frameDurationMs;
    if (ts - lastTs > frameDurationMs) {
      lastTs = ts;
    }

    if (playingLoop) {
      frameIndex = (frameIndex + 1) % playingFrames.length;
      drawFrame(playingFrames[frameIndex]);
    } else if (frameIndex < playingFrames.length - 1) {
      frameIndex += 1;
      drawFrame(playingFrames[frameIndex]);
    } else {
      stopLoop();
      return;
    }
  }

  rafId = requestAnimationFrame(tick);
}

async function play(actionId: ActionId) {
  stopLoop();
  const config = getAction(actionId);
  playingAction = actionId;
  playingLoop = config.loop;
  playingFrames = config.frames;
  frameDurationMs = 1000 / config.fps;
  frameIndex = 0;
  lastTs = 0;

  if (!playingFrames.length) return;

  await preload(playingFrames);
  if (playingAction !== actionId) return;

  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = STAGE_WIDTH;
    canvas.height = STAGE_HEIGHT;
  }

  drawFrame(playingFrames[0]);
  if (playingFrames.length > 1) {
    rafId = requestAnimationFrame(tick);
  }
}

watch(
  () => props.action,
  (actionId) => {
    void play(actionId);
  },
);

onMounted(() => {
  void play(props.action);
});

onUnmounted(() => stopLoop());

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
    :style="{
      width: `${STAGE_WIDTH}px`,
      height: `${STAGE_HEIGHT}px`,
      transform: `scale(${scale})`,
    }"
    @mousedown.left="onMouseDown"
    @dblclick.stop.prevent="emit('openPanel')"
    @contextmenu.prevent="emit('openPanel')"
  >
    <canvas
      ref="canvasRef"
      class="sprite"
      :width="STAGE_WIDTH"
      :height="STAGE_HEIGHT"
    />
  </div>
</template>

<style scoped>
.stage {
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
  width: 238px;
  height: 400px;
  pointer-events: none;
}
</style>
