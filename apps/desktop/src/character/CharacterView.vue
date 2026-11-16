<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
  getAction,
  getActions,
  contentRevision,
  resolveDisplaySize,
  type ActionId,
  type CharacterId,
} from "./animations";

const props = defineProps<{
  action: ActionId;
  character: CharacterId;
  fps: number;
  playback: number;
  playOnce?: boolean;
}>();

const emit = defineEmits<{
  dragStart: [event: PointerEvent];
  openPanel: [];
  resize: [size: { width: number; height: number }];
  finished: [];
}>();

const canvasRef = ref<HTMLCanvasElement | null>(null);
const stageWidth = ref(200);
const stageHeight = ref(274);
const imageCache = new Map<string, HTMLImageElement>();
const displayCache = new Map<CharacterId, Promise<ReturnType<typeof resolveDisplaySize>>>();

let frameIndex = 0;
let rafId = 0;
let lastTs = 0;
let playRequest = 0;
let playingLoop = true;
let playingFrames: string[] = getAction(props.action, props.character).frames;
let frameDurationMs = 1000 / Math.max(1, props.fps);
let drawW = 200;
let drawH = 274;
let sourceRect = { x: -200 / 548, y: 0, width: 400 / 548, height: 1 };
let drawScale = 274;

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

/** Cache one shared boundary for every action of a character to prevent resizing during playback. */
function loadCharacterSize(characterId: CharacterId) {
  let pending = displayCache.get(characterId);
  if (!pending) {
    const frames = getActions(characterId).flatMap((item) => item.frames);
    pending = Promise.all(frames.map((src) => loadImage(src))).then(resolveDisplaySize);
    displayCache.set(characterId, pending);
  }
  return pending;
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
  const width = img.naturalWidth / img.naturalHeight * drawScale;
  const x = padding - (img.naturalWidth / (2 * img.naturalHeight) + sourceRect.x) * drawScale;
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
  stopLoop();
  const request = ++playRequest;
  const config = getAction(actionId, props.character);
  playingLoop = config.loop && !props.playOnce;
  playingFrames = config.frames;
  frameDurationMs = 1000 / Math.max(1, config.fps * props.fps / 24);
  frameIndex = 0;
  lastTs = 0;

  if (!playingFrames.length) {
    canvasRef.value?.getContext("2d")?.clearRect(0, 0, drawW, drawH);
    return;
  }

  const size = await loadCharacterSize(props.character);
  if (request !== playRequest) return;

  applySourceSize(size);
  await nextTick();
  if (request !== playRequest) return;

  drawFrame(playingFrames[0]);
  if (playingFrames.length > 1 || !playingLoop) {
    rafId = requestAnimationFrame(tick);
  }
}

watch(
  () => [props.action, props.character, props.playback, contentRevision.value] as const,
  ([actionId, , , revision], previous) => {
    if (previous && revision !== previous[3]) {
      displayCache.clear();
      imageCache.clear();
    }
    void play(actionId).catch(() => { stopLoop(); });
  },
);

watch(
  () => props.fps,
  (fps) => {
    frameDurationMs = 1000 / Math.max(1, getAction(props.action, props.character).fps * fps / 24);
  },
);

onMounted(() => {
  void play(props.action).catch(() => { stopLoop(); });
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
