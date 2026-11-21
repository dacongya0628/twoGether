<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";
import { ask } from "@tauri-apps/plugin-dialog";
import { BookOpen, Check, Pencil, Play, Plus, Trash2, Upload, X } from "lucide-vue-next";
import { unzip } from "fflate";
import { localCharacters, loadLocalCharacters, saveLocalCharacter, deleteLocalCharacter, prepareLocalAction, readLocalPack, type LocalActionDraft, type LocalCharacter } from "../character/local-characters";

const emit = defineEmits<{ changed: []; }>();
const dialog = ref<HTMLDialogElement | null>(null), guide = ref<HTMLDialogElement | null>(null);
const editingId = ref(""), name = ref(""), defaultId = ref("idle"), drafts = ref<LocalActionDraft[]>([]);
const busy = ref(false), error = ref(""), status = ref("");
const preview = ref<HTMLCanvasElement | null>(null);
let previewTimer: ReturnType<typeof setInterval> | undefined, previewRequest = 0;

/** Release playback and prevent late decodes from changing a closed editor. */
function stopPreview() {
  previewRequest++; clearInterval(previewTimer); previewTimer = undefined;
  preview.value?.getContext("2d")?.clearRect(0, 0, 280, 274);
}

/** Open a personal character form while retaining existing action identifiers. */
function open(character?: LocalCharacter) {
  stopPreview(); editingId.value = character?.id ?? ""; name.value = character?.name ?? ""; defaultId.value = character?.defaultActionId ?? "idle";
  drafts.value = character?.actions.map(action => ({ id: action.id, name: action.name, fps: action.fps, loop: action.loop })) ?? [{ id: "idle", name: "待机", fps: 24, loop: true }];
  error.value = ""; dialog.value?.showModal();
}

/** Assign a unique internal id while users enter only display names. */
function addAction() {
  let index = drafts.value.length;
  while (drafts.value.some(item => item.id === `action_${index}`)) index++;
  drafts.value.push({ id: `action_${index}`, name: "", fps: 24, loop: false });
}

/** Persist a complete character before announcing it to the desktop picker. */
async function save() {
  if (busy.value) return;
  busy.value = true; error.value = ""; stopPreview();
  try { await saveLocalCharacter(editingId.value, name.value, defaultId.value, drafts.value); status.value = "本地角色已保存"; dialog.value?.close(); emit("changed"); }
  catch (failure) { error.value = failure instanceof Error ? failure.message : "导入失败，原角色未修改"; }
  finally { busy.value = false; }
}

/** Confirm deletion before reclaiming personal artwork. */
async function remove(character: LocalCharacter) {
  if (busy.value || !await ask(`删除「${character.name}」及其本地素材？`, { title: "删除本地角色", kind: "warning" })) return;
  busy.value = true;
  try { await deleteLocalCharacter(character.id); status.value = "本地角色已删除"; emit("changed"); }
  catch (failure) { status.value = failure instanceof Error ? failure.message : "删除失败"; }
  finally { busy.value = false; }
}

/** Keep the selected ZIP scoped to one action and allow reselecting the same file. */
function selectFile(event: Event, draft: LocalActionDraft) {
  const input = event.target as HTMLInputElement;
  draft.file = input.files?.[0]; input.value = ""; stopPreview();
}

/** Validate and preview one action with display-sized frames before committing changes. */
async function previewAction(draft: LocalActionDraft) {
  if (busy.value) return;
  stopPreview(); const request = previewRequest; busy.value = true; error.value = "";
  try {
    const existing = localCharacters.value.find(item => item.id === editingId.value)?.actions.find(item => item.id === draft.id);
    const bytes = draft.file ? (await prepareLocalAction(draft.file)).bytes : existing ? await readLocalPack<ArrayBuffer>(existing.sha256) : undefined;
    if (!bytes) throw new Error("请先为此动作选择ZIP");
    const files = await new Promise<Record<string, Uint8Array>>((resolve, reject) => unzip(new Uint8Array(bytes), (failure, result) => failure ? reject(failure) : resolve(result)));
    const images: HTMLCanvasElement[] = [];
    for (const file of Object.keys(files).sort()) {
      if (request !== previewRequest) return;
      const image = new Image(), url = URL.createObjectURL(new Blob([files[file] as BlobPart], { type: "image/png" }));
      try {
        image.src = url; await image.decode();
        const canvas = document.createElement("canvas"), ratio = Math.min(1, 280 / image.naturalWidth, 274 / image.naturalHeight);
        canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio)); canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
        canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height); images.push(canvas);
      } finally { image.src = ""; URL.revokeObjectURL(url); }
    }
    if (request !== previewRequest) return;
    let index = 0;
    /** Draw inside a fixed viewport so animation frames cannot resize the editor. */
    const draw = () => {
      const canvas = preview.value, image = images[index++ % images.length];
      if (!canvas || !image) return;
      const context = canvas.getContext("2d")!; context.clearRect(0, 0, 280, 274);
      context.drawImage(image, (280 - image.width) / 2, (274 - image.height) / 2);
    };
    draw(); previewTimer = setInterval(draw, 1000 / draft.fps);
  } catch (failure) { error.value = failure instanceof Error ? failure.message : "预览失败"; }
  finally { busy.value = false; }
}

onMounted(() => { void loadLocalCharacters().catch(() => { status.value = "本地存储暂不可用，请重新打开面板"; }); });
onUnmounted(stopPreview);
</script>

<template>
  <section class="local-section" aria-label="本地角色管理">
    <div class="heading"><h2>本地角色</h2><div class="tools"><button type="button" class="icon" title="导入教程" aria-label="打开本地角色导入教程" @click="guide?.showModal()"><BookOpen :size="16" /></button><button type="button" class="command" :disabled="busy" @click="open()"><Plus :size="16" />导入角色</button></div></div>
    <p v-if="!localCharacters.length" class="muted">暂无本地角色</p>
    <div v-for="character in localCharacters" :key="character.id" class="local-row"><div><strong>{{ character.name }}</strong><p>{{ character.actions.length }} 个动作 · {{ (character.bytes / 1024 / 1024).toFixed(1) }} MB</p></div><button type="button" class="icon" :aria-label="`编辑本地角色${character.name}`" title="编辑" :disabled="busy" @click="open(character)"><Pencil :size="16" /></button><button type="button" class="icon" :aria-label="`删除本地角色${character.name}`" title="删除" :disabled="busy" @click="remove(character)"><Trash2 :size="16" /></button></div>
    <p v-if="status" class="muted" role="status">{{ status }}</p>
  </section>
  <dialog ref="dialog" class="local-dialog" @cancel="busy && $event.preventDefault()" @close="stopPreview">
    <form @submit.prevent="save">
      <div class="heading"><h2>{{ editingId ? '编辑本地角色' : '导入本地角色' }}</h2><button type="button" class="icon" aria-label="关闭本地角色编辑" title="关闭" :disabled="busy" @click="dialog?.close()"><X :size="18" /></button></div>
      <fieldset :disabled="busy">
        <label class="field">角色名称<input v-model="name" maxlength="40" required /></label>
        <label class="field">默认动作<select v-model="defaultId" @change="stopPreview"><option v-for="draft in drafts" :key="draft.id" :value="draft.id">{{ draft.name || draft.id }}</option></select></label>
        <div v-for="draft in drafts" :key="draft.id" class="action-row">
          <div class="action-fields"><label class="field">动作名称<input v-model="draft.name" maxlength="40" required /></label><label class="field">帧率<input v-model.number="draft.fps" type="number" min="4" max="30" required @change="stopPreview" /></label></div>
          <div class="tools"><label class="file"><Upload :size="14" />{{ draft.file?.name || '选择动作ZIP' }}<input type="file" accept=".zip" @change="selectFile($event, draft)" /></label><label class="loop"><input v-model="draft.loop" type="checkbox" :disabled="draft.id === defaultId" />循环</label><button type="button" class="icon" title="预览动作" aria-label="预览本地动作" @click="previewAction(draft)"><Play :size="16" /></button><button type="button" class="icon" title="移除动作" aria-label="移除本地动作" :disabled="drafts.length === 1" @click="drafts = drafts.filter(item => item !== draft); defaultId = drafts.some(item => item.id === defaultId) ? defaultId : drafts[0].id; stopPreview()"><Trash2 :size="16" /></button></div>
        </div>
        <button type="button" class="command" :disabled="drafts.length >= 30" @click="addAction"><Plus :size="16" />添加动作</button>
        <canvas ref="preview" class="preview" width="280" height="274" aria-label="本地动作预览"></canvas>
      </fieldset>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <div class="footer"><button type="button" class="command" @click="guide?.showModal()"><BookOpen :size="16" />导入教程</button><button type="submit" class="command primary" :disabled="busy"><Check :size="16" />{{ busy ? '正在处理素材…' : '保存到本机' }}</button></div>
    </form>
  </dialog>
  <dialog ref="guide" class="local-dialog guide">
    <div class="heading"><h2>本地角色导入教程</h2><button type="button" class="icon" aria-label="关闭导入教程" title="关闭" @click="guide?.close()"><X :size="18" /></button></div>
    <h3>1. 准备图片</h3><p>将动画导出为透明背景的PNG序列帧。同一个动作的画布尺寸须一致，建议所有动作保持相同画布、人物比例和脚底位置。GIF、视频和单张精灵图请先在绘图工具中导出PNG序列。</p>
    <h3>2. 一个动作一个ZIP</h3><p>使用补零的连续编号命名，按文件名中的数字顺序播放。只压缩这个动作的PNG，不要放入其他动作或说明文件。</p><pre>待机.zip&#10;  frame_0000.png&#10;  frame_0001.png&#10;  frame_0002.png&#10;挥手.zip&#10;  frame_0000.png&#10;  frame_0001.png</pre>
    <h3>3. 导入并设置</h3><ol><li>点击「导入角色」，填写角色名称。</li><li>为「待机」选择ZIP，帧率默认24，可设4–30。</li><li>点击「添加动作」，分别填写名称并选择ZIP。</li><li>选择默认动作（导入时须勾选循环）；其他动作可单独设置循环。有多个动作时桌面会随机轮换且不连播同一个，只有一个动作时才循环默认。点击动作旁的播放按钮预览。</li><li>点击「保存到本机」，校验通过后在伙伴列表选择这个角色。</li></ol>
    <p>桌面「播放速度」会按百分比缩放所有动作；实际速度与预览不同时，请在「桌面上的模样」中核对（100% 为原速）。</p>
    <h3>4. 素材限制</h3><p>每个动作ZIP不超过64 MB，包含1–512帧；每张PNG不超过20 MB，宽高均不超过2048像素；每个动作解压总量不超过128 MB。每个角色最多30个动作、保存素材总量不超过256 MB，本机最多20个本地角色。</p>
    <h3>5. 编辑与删除</h3><p>点击角色旁的编辑按钮修改名称、帧率和默认动作，添加或移除动作；替换素材时重新选择ZIP，未选择的已有动作保留原图。删除角色前会再次确认。</p>
    <h3>6. 常见问题</h3><p>报尺寸不一致：将同一动作所有帧导出为同一画布大小。报无效PNG：确认文件是实际PNG，不是改后缀的JPG或损坏图片。报超限或保存失败：降低分辨率、帧数或减少动作，检查磁盘空间后重试；失败不覆盖原角色。</p><p>本地角色仅保存在当前电脑，不上传、不同步到其他设备，也不会被服务器资源更新或下载缓存清理删除。网页留言不会展示本地角色动作；重装系统或清除应用数据前，请保留原始ZIP以便重新导入。</p>
  </dialog>
</template>

<style scoped>
.local-section { padding: 24px 0; border-bottom: 1px solid var(--line); }
.heading, .tools, .footer, .local-row { display: flex; align-items: center; gap: 10px; }
.heading, .footer { justify-content: space-between; }
h2 { margin: 0; font-size: 15px; } h3 { margin: 20px 0 8px; font-size: 13px; }
.local-row { padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 12px; }
.local-row > div { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.local-row p, .muted { margin: 6px 0 0; color: var(--muted); font-size: 11px; }
.icon, .command, .file { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; border: 1px solid #e3dce5; border-radius: 6px; background: #fff; color: var(--ink); font-size: 12px; cursor: pointer; }
.icon { width: 34px; flex-shrink: 0; } .command { padding: 7px 10px; } .primary { background: var(--accent); color: #fff; border-color: var(--accent); }
button:disabled, fieldset:disabled .file { opacity: .5; cursor: default; }
.tools { flex-wrap: wrap; } .footer { margin-top: 18px; flex-wrap: wrap; }
.local-dialog { width: min(540px, calc(100% - 24px)); max-height: calc(100dvh - 32px); padding: 22px; overflow-y: auto; border: 1px solid #eddee7; border-radius: 8px; background: #fff; color: #3e3a44; --ink: #3e3a44; --muted: #85818b; --accent: #b94c6d; --line: #eee5eb; }
.local-dialog::backdrop { background: #3e354655; }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
.field { display: flex; flex-direction: column; gap: 7px; margin-top: 14px; min-width: 0; font-size: 12px; }
.field input, .field select { width: 100%; min-width: 0; padding: 9px; border: 1px solid #e3dce5; border-radius: 6px; color: var(--ink); background: #fff; }
.action-row { padding: 4px 0 16px; margin-bottom: 12px; border-bottom: 1px solid var(--line); }
.action-fields { display: grid; grid-template-columns: minmax(0, 1fr) 80px; gap: 12px; margin-bottom: 10px; }
.file { position: relative; padding: 7px 10px; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }
.file input { position: absolute; inset: 0; opacity: 0; width: 100%; cursor: pointer; }
.file:focus-within { outline: 2px solid var(--accent); } .loop { display: flex; gap: 5px; align-items: center; font-size: 12px; }
.preview { display: block; margin: 16px auto 0; width: min(280px, 100%); aspect-ratio: 280 / 274; background: #faf6f8; }
.error { color: #b34a62; font-size: 12px; overflow-wrap: anywhere; }
.guide { line-height: 1.8; font-size: 12px; } .guide p { margin: 8px 0; } .guide ol { padding-left: 22px; } .guide pre { padding: 12px; overflow-x: auto; background: #faf6f8; font-size: 11px; }
</style>
