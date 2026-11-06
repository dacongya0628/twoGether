<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import {
  getAction,
  resolveDisplaySize,
  type ActionId,
} from "./animations";

const props = defineProps<{
  action: ActionId;
  scale: number;
  fps: number;
}>();

const emit = defineEmits<{
  dragStart: [];
  select: [];
  openPanel: [];
}>();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const stageWidth = ref(200);
const stageHeight = ref(274);
const imageCache = new Map<string, HTMLImageElement>();

let frameIndex = 0;
let rafId = 0;
let lastTs = 0;
let playingAction: ActionId = props.action;
let playingLoop = true;
let playingFrames: string[] = getAction(props.action).frames;
let frameDurationMs = 1000 / Math.max(1, props.fps);
let drawW = 200;
let drawH = 274;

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

/** Apply canvas size from first frame's natural pixels. */
function applySourceSize(img: HTMLImageElement) {
  const size = resolveDisplaySize(img.naturalWidth, img.naturalHeight);
  drawW = size.width;
  drawH = size.height;
  stageWidth.value = size.width;
  stageHeight.value = size.height;

  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = drawW;
    canvas.height = drawH;
  }
}

/** Same-size frames: always draw full-bleed at fixed integer rect. */
function drawFrame(src: string) {
  const canvas = canvasRef.value;
  if (!canvas) return;
  const img = imageCache.get(src);
  if (!img) return;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (canvas.width !== drawW || canvas.height !== drawH) {
    canvas.width = drawW;
    canvas.height = drawH;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, drawW, drawH);
  ctx.drawImage(img, 0, 0, drawW, drawH);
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
  frameDurationMs = 1000 / Math.max(1, props.fps);
  frameIndex = 0;
  lastTs = 0;

  if (!playingFrames.length) return;

  await preload(playingFrames);
  if (playingAction !== actionId) return;

  const first = imageCache.get(playingFrames[0]);
  if (first) applySourceSize(first);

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

watch(
  () => props.fps,
  (fps) => {
    frameDurationMs = 1000 / Math.max(1, fps);
  },
);

onMounted(() => {
  void play(props.action);
});

onUnmounted(() => stopLoop());

/** Drag to move window; click (no move) selects character for action orbs. */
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

  const onUp = () => {
    cleanup();
    if (!dragging) emit("select");
  };

  const cleanup = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}
</script>

<template>
  <div
    class="stage"
    :style="{
      width: `${stageWidth}px`,
      height: `${stageHeight}px`,
      transform: `scale(${scale})`,
    }"
    @mousedown.left="onMouseDown"
    @dblclick.stop.prevent="emit('openPanel')"
    @contextmenu.prevent="emit('openPanel')"
  >
    <canvas
      ref="canvasRef"
      class="sprite"
      :width="stageWidth"
      :height="stageHeight"
      :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }"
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
  pointer-events: none;
}
</style>
