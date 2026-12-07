<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { apiRequest } from "../api/client";
import { useInboxCredential } from "../desktop/owned-inbox";
import { loadPetState, savePetState } from "../desktop/storage";

const credential = useInboxCredential();
const enabled = ref(false);
const ready = ref(false);
const saving = ref(false);
const error = ref("");
const retry = ref(0);
const autoFloat = ref(false);
const autoFloatBusy = ref(true);
const autoFloatError = ref("");

/** Restore the local display preference independently of the online receive setting. */
async function loadAutoFloat() {
  autoFloatBusy.value = true;
  autoFloatError.value = "";
  try { autoFloat.value = (await loadPetState()).autoFloatImages; }
  catch { autoFloatError.value = "自动悬浮设置读取失败，请重试"; }
  finally { autoFloatBusy.value = false; }
}

/** Persist only the automatic display preference; receiving pictures remains independent. */
async function changeAutoFloat(event: Event) {
  const input = event.target as HTMLInputElement;
  const next = input.checked;
  input.checked = autoFloat.value;
  if (autoFloatBusy.value) return;
  autoFloatBusy.value = true;
  autoFloatError.value = "";
  try {
    await savePetState({ autoFloatImages: next });
    autoFloat.value = next;
  } catch { autoFloatError.value = "自动悬浮设置保存失败，请重试"; }
  finally { autoFloatBusy.value = false; }
}

onMounted(loadAutoFloat);

watch([credential, retry], ([token], _old, cleanup) => {
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), 15_000);
  let current = true;
  cleanup(() => { current = false; request.abort(); clearTimeout(timer); });
  ready.value = false;
  error.value = "";
  if (!token) return;
  void apiRequest<{ enabled: boolean }>("/inbox/preferences/images", { token, signal: request.signal }).then((data) => {
    if (request.signal.aborted) return;
    enabled.value = data.enabled;
    ready.value = true;
  }).catch(() => { if (current) error.value = "图片接收设置读取失败，请重试"; }).finally(() => clearTimeout(timer));
}, { immediate: true });

/** Save the recipient preference before presenting the new checkbox state. */
async function change(event: Event) {
  const input = event.target as HTMLInputElement;
  const next = input.checked;
  input.checked = enabled.value;
  const token = credential.value;
  if (!token || saving.value) return;
  saving.value = true;
  error.value = "";
  try {
    await apiRequest("/inbox/preferences/images", { method: "POST", token, body: { enabled: next }, signal: AbortSignal.timeout(15_000) });
    if (credential.value === token) enabled.value = next;
  } catch { error.value = "设置保存失败，请联网后重试"; }
  finally { saving.value = false; }
}
</script>

<template>
  <div class="image-setting">
    <label><input type="checkbox" :checked="enabled" :disabled="!ready || saving" @change="change" /> 接收伙伴发来的图片</label>
    <p v-if="error" role="status">{{ error }} <button v-if="!ready" type="button" @click="retry++">重试</button></p>
    <label><input type="checkbox" :checked="autoFloat" :disabled="autoFloatBusy" @change="changeAutoFloat" /> 收到图片时自动悬浮</label>
    <p v-if="autoFloatError" role="status">{{ autoFloatError }} <button type="button" :disabled="autoFloatBusy" @click="loadAutoFloat">重新读取</button></p>
  </div>
</template>

<style scoped>
.image-setting { margin-top: 16px; font-size: 12px; }
label { display: flex; align-items: center; gap: 8px; min-height: 32px; cursor: pointer; }
input { width: 16px; height: 16px; margin: 0; accent-color: #b94c6d; }
p { margin: 6px 0 0; color: #b34a62; line-height: 1.7; }
button { border: 0; background: none; color: inherit; text-decoration: underline; cursor: pointer; font: inherit; padding: 4px 8px; }
input:focus-visible, button:focus-visible { outline: 2px solid #b94c6d; outline-offset: 3px; }
</style>
