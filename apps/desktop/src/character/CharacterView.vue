<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
  getAction,
  getActions,
  getDefaultAction,
  contentRevision,
  resolveDisplaySize,
  type ActionId,
  type CharacterId,
} from "./animations";
import { invalidateActionFrames, releaseActionFrames } from "./content";

const props = defineProps<{
  action: ActionId;
  character: CharacterId;
  playbackSpeed: number;
  playback: number;
  playOnce?: boolean;
}>();

const emit = defineEmits<{
  dragStart: [event: PointerEvent];
  openPanel: [];
  resize: [size: { width: number; height: number }];
  finished: [];
  failed: [];
}>();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const stageWidth = ref(200);
const stageHeight = ref(274);
const imageCache = new Map<string, HTMLCanvasElement>();
const displayCache = new Map<string, ReturnType<typeof resolveDisplaySize>>();
let disposed = false;

let frameIndex = 0;
let rafId = 0;
let lastTs = 0;
let playRequest = 0;
let playingLoop = true;
let playingFrames: string[] = getAction(props.action, props.character).frames;
let frameDurationMs = 1000 / Math.max(1, props.playbackSpeed / 100 * 24);
let drawW = 200;
let drawH = 274;
let sourceRect = { x: -200 / 548, y: 0, width: 400 / 548, height: 1 };
let drawScale = 274;

/** Retain display-sized pixels rather than full-resolution decoded source images. */
function loadImage(src: string, request: number): Promise<HTMLCanvasElement> {
  const cached = imageCache.get(src);
  if (cached) { imageCache.delete(src); imageCache.set(src, cached); return Promise.resolve(cached); }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const ratio = Math.min(1, 560 / img.naturalWidth, 548 / img.naturalHeight);
        canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法读取动作图片");
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        img.onload = img.onerror = null;
        img.src = "";
        if (!disposed && request === playRequest) imageCache.set(src, canvas);
        resolve(canvas);
      } catch (error) { reject(error); }
    };
    img.onerror = () => reject(new Error(`Failed to load ${src}`));
    img.src = src;
  });
}

/** Normalize the character's visible bounds while keeping one crop for the entire animation. */
function applySourceSize(size: ReturnType<typeof resolveDisplaySize>) {
  drawW = size.width;
  drawH = size.height;
  sourceRect = size.source;
  drawScale = size.scale;
  stageWidth.value = size.width;
  stageHeight.value = size.height;
  emit("resize", { width: size.width, height: size.height });

  const canvas = canvasRef.value;
  if (canvas) {
    canvas.width = drawW;
    canvas.height = drawH;
  }
}

/** Preserve aspect ratio and align every frame to the same bottom center. */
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
  const padding = (drawW - sourceRect.width * drawScale) / 2;
  const width = img.width / img.height * drawScale;
  const x = padding - (img.width / (2 * img.height) + sourceRect.x) * drawScale;
  const y = drawH - (sourceRect.y + sourceRect.height) * drawScale;
  ctx.drawImage(img, x, y, width, drawScale);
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
      emit("finished");
      return;
    }
  }

  rafId = requestAnimationFrame(tick);
}

/** Restart playback and discard stale loads after a character change. */
async function play(actionId: ActionId) {
  const request = ++playRequest;
  const config = getAction(actionId, props.character);
  if (!config.frames.length) {
    stopLoop();
    imageCache.clear();
    displayCache.clear();
    canvasRef.value?.getContext("2d")?.clearRect(0, 0, drawW, drawH);
    return;
  }

  const images: HTMLCanvasElement[] = [];
  try {
    for (const src of config.frames) {
      images.push(await loadImage(src, request));
      if (request !== playRequest) return;
    }
  } catch (error) {
    if (request !== playRequest) return;
    invalidateActionFrames(props.character, actionId);
    throw error;
  }
  const size = displayCache.get(config.frames[0]) ?? resolveDisplaySize(images);
  displayCache.set(config.frames[0], size);
  stopLoop();
  playingLoop = config.loop && !props.playOnce;
  playingFrames = config.frames;
  frameDurationMs = 1000 / Math.max(1, config.fps * props.playbackSpeed / 100);
  frameIndex = 0;
  lastTs = 0;

  applySourceSize({ ...size, width: 280 });
  await nextTick();
  if (request !== playRequest) return;

  drawFrame(playingFrames[0]);
  releaseActionFrames(props.character, actionId);
  const protectedFrames = new Set([...getAction(getDefaultAction(props.character), props.character).frames, ...playingFrames]);
  const retained = new Set(getActions(props.character).flatMap(item => item.frames));
  let cachedBytes = [...imageCache.values()].reduce((total, image) => total + image.width * image.height * 4, 0);
  for (const src of imageCache.keys()) {
    if (!retained.has(src) || (cachedBytes > 64 * 1024 * 1024 && !protectedFrames.has(src))) {
      const image = imageCache.get(src)!;
      cachedBytes -= image.width * image.height * 4;
      imageCache.delete(src);
    }
  }
  for (const src of displayCache.keys()) {
    if (!retained.has(src)) displayCache.delete(src);
  }
  if (playingFrames.length > 1 || !playingLoop) {
    rafId = requestAnimationFrame(tick);
  }
}

watch(
  () => [props.action, props.character, props.playback, contentRevision.value] as const,
  ([actionId]) => {
    void play(actionId).catch(() => { emit("failed"); });
  },
);

watch(
  () => props.playbackSpeed,
  (playbackSpeed) => {
    frameDurationMs = 1000 / Math.max(1, getAction(props.action, props.character).fps * playbackSpeed / 100);
  },
);

onMounted(() => {
  void play(props.action).catch(() => { emit("failed"); });
});

onUnmounted(() => {
  disposed = true;
  playRequest += 1;
  stopLoop();
  imageCache.clear();
  displayCache.clear();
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
