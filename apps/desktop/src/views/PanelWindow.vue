<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ACTIONS, type ActionId } from "../character/animations";
import { ensureInboxCode, loadPetState, savePetState } from "../desktop/storage";
import { emitAction, emitClickThrough, emitFps, emitScale } from "../desktop/events";
import { setPetVisible } from "../desktop/window";
import { createInboxCode } from "../desktop/inbox";

const scale = ref(1);
const fps = ref(12);
const clickThrough = ref(false);
const petVisible = ref(true);
const inboxCode = ref("");
const ownerName = ref("");
const copied = ref(false);

const sayPageBase = import.meta.env.VITE_SAY_PAGE_URL ?? "http://127.0.0.1:5926";
const shareUrl = computed(() => {
  const base = sayPageBase.replace(/\/$/, "");
  const params = new URLSearchParams({ code: inboxCode.value });
  const name = ownerName.value.trim();
  if (name) params.set("name", name);
  return `${base}/?${params.toString()}`;
});

onMounted(async () => {
  const state = await loadPetState();
  scale.value = state.scale;
  fps.value = state.fps ?? 12;
  clickThrough.value = state.clickThrough;
  ownerName.value = state.ownerName ?? "";
  inboxCode.value = await ensureInboxCode(createInboxCode);
});

async function onOwnerNameChange() {
  const name = ownerName.value.trim().slice(0, 20);
  ownerName.value = name;
  await savePetState({ ownerName: name });
}

async function triggerAction(actionId: ActionId) {
  await emitAction(actionId);
}

async function onScaleChange() {
  await emitScale(scale.value);
  await savePetState({ scale: scale.value });
}

async function onFpsChange() {
  const next = Math.min(30, Math.max(4, Math.round(Number(fps.value) || 12)));
  fps.value = next;
  await emitFps(next);
  await savePetState({ fps: next });
}

async function onClickThroughChange() {
  await emitClickThrough(clickThrough.value);
  await savePetState({ clickThrough: clickThrough.value });
}

async function togglePetVisible() {
  petVisible.value = !petVisible.value;
  await setPetVisible(petVisible.value);
}

async function copyShareUrl() {
  try {
    await navigator.clipboard.writeText(shareUrl.value);
    copied.value = true;
    window.setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    // ignore clipboard failures
  }
}
</script>

<template>
  <main class="panel">
    <header>
      <h1>TwoGether</h1>
      <p>控制面板 · 动画与桌面设置</p>
    </header>

    <section>
      <h2>留言入口</h2>
      <p class="hint">别人打开下面链接，发一句话，桌宠头顶会弹出消息框。</p>
      <label class="owner-row">
        <span>主人名字</span>
        <input
          v-model="ownerName"
          type="text"
          maxlength="20"
          placeholder="例如：小聪"
          @change="onOwnerNameChange"
        />
      </label>
      <label class="row code-row">
        <span>收件码</span>
        <strong>{{ inboxCode || "——" }}</strong>
      </label>
      <div class="share">
        <input :value="shareUrl" readonly />
        <button type="button" class="secondary" @click="copyShareUrl">
          {{ copied ? "已复制" : "复制链接" }}
        </button>
      </div>
    </section>

    <section>
      <h2>角色动作</h2>
      <div class="actions">
        <button
          v-for="item in ACTIONS"
          :key="item.actionId"
          type="button"
          @click="triggerAction(item.actionId)"
        >
          {{ item.label }}
        </button>
      </div>
      <p class="hint">也可点击桌面角色，在身边的悬浮球里选动作。</p>
    </section>

    <section>
      <h2>桌面设置</h2>
      <label class="row">
        <span>角色大小</span>
        <input
          v-model.number="scale"
          type="range"
          min="0.7"
          max="1.4"
          step="0.05"
          @change="onScaleChange"
        />
        <em>{{ scale.toFixed(2) }}</em>
      </label>
      <label class="row">
        <span>动画帧频</span>
        <input
          v-model.number="fps"
          type="range"
          min="4"
          max="30"
          step="1"
          @change="onFpsChange"
        />
        <em>{{ fps }}fps</em>
      </label>
      <label class="row">
        <span>鼠标穿透</span>
        <input v-model="clickThrough" type="checkbox" @change="onClickThroughChange" />
      </label>
      <button type="button" class="secondary" @click="togglePetVisible">
        {{ petVisible ? "隐藏角色窗口" : "显示角色窗口" }}
      </button>
    </section>

    <footer>
      <p>提示：单击角色弹出动作球；拖动角色移动；双击/右键打开本面板。</p>
    </footer>
  </main>
</template>

<style scoped>
.panel {
  min-height: 100%;
  padding: 24px 24px 48px;
  box-sizing: border-box;
  background: linear-gradient(160deg, #f7fbff 0%, #eef3f8 55%, #e8eef6 100%);
  color: #1f2a37;
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
}

header h1 {
  margin: 0;
  font-size: 28px;
  letter-spacing: 0.02em;
}

header p,
footer p,
.hint {
  margin: 8px 0 0;
  color: #5b6b7c;
  font-size: 13px;
}

section {
  margin-top: 28px;
}

h2 {
  margin: 0 0 12px;
  font-size: 16px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px;
}

button {
  border: 0;
  border-radius: 10px;
  padding: 10px 16px;
  background: #2f6fed;
  color: #fff;
  font-size: 14px;
  cursor: pointer;
}

button:hover {
  background: #245bd0;
}

button.secondary {
  background: #44566c;
}

.row {
  display: grid;
  grid-template-columns: 88px 1fr 56px;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  font-size: 14px;
}

.row em {
  white-space: nowrap;
  justify-self: end;
}

.owner-row {
  display: grid;
  grid-template-columns: 88px 1fr;
  align-items: center;
  gap: 10px;
  margin: 12px 0;
  font-size: 14px;
}

.owner-row input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid #c9d4e2;
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 14px;
  color: #1f2a37;
  background: #fff;
}

.code-row {
  grid-template-columns: 88px 1fr;
  margin-top: 12px;
}

.code-row strong {
  font-size: 20px;
  letter-spacing: 0.12em;
}

.share {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 8px;
  margin-top: 8px;
}

.share input {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid #c9d4e2;
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 12px;
  color: #1f2a37;
  background: #fff;
}

em {
  font-style: normal;
  text-align: right;
  color: #5b6b7c;
}
</style>
