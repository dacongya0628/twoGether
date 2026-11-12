<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import {
  getAction,
  resolveDisplaySize,
  type ActionId,
  type CharacterId,
} from "./animations";

const props = defineProps<{
  action: ActionId;
  character: CharacterId;
  fps: number;
}>();

const emit = defineEmits<{
  dragStart: [event: PointerEvent];
  openPanel: [];
}>();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const stageWidth = ref(200);
const stageHeight = ref(274);
const imageCache = new Map<string, HTMLImageElement>();

let frameIndex = 0;
let rafId = 0;
let lastTs = 0;
let playRequest = 0;
let playingLoop = true;
let playingFrames: string[] = getAction(props.action, props.character).frames;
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

/** Restart playback and discard stale loads after a character change. */
async function play(actionId: ActionId) {
  stopLoop();
  const request = ++playRequest;
  const config = getAction(actionId, props.character);
  playingLoop = config.loop;
  playingFrames = config.frames;
  frameDurationMs = 1000 / Math.max(1, props.fps);
  frameIndex = 0;
  lastTs = 0;

  if (!playingFrames.length) return;

  await preload(playingFrames);
  if (request !== playRequest) return;

  const first = imageCache.get(playingFrames[0]);
  if (first) applySourceSize(first);

  drawFrame(playingFrames[0]);
  if (playingFrames.length > 1) {
    rafId = requestAnimationFrame(tick);
  }
}

watch(
  () => [props.action, props.character] as const,
  ([actionId]) => {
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

onUnmounted(() => {
  playRequest += 1;
  stopLoop();
});

/** Forward the pointer so the window can distinguish a click from a drag. */
function onPointerDown(event: PointerEvent) {
  if (event.button === 0) emit("dragStart", event);
}
</script>

<template>
  <div
    class="stage"
    :style="{
      width: `${stageWidth}px`,
      height: `${stageHeight}px`,
    }"
    @pointerdown.left="onPointerDown"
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
  cursor: grab;
  user-select: none;
  touch-action: none;
}

.stage:active {
  cursor: grabbing;
}

.sprite {
  pointer-events: none;
}
</style>
