<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { storeToRefs } from "pinia";
import { ACTIONS, type ActionId } from "../character/animations";
import { loadPetState, savePetState } from "../desktop/storage";
import { emitAction, emitClickThrough, emitScale } from "../desktop/events";
import { setPetVisible } from "../desktop/window";
import { useSessionStore } from "../stores/session";

const session = useSessionStore();
const {
  bootstrapped,
  loading,
  error,
  user,
  character,
  partner,
  binding,
  lastInviteCode,
  isLoggedIn,
  hasCharacter,
} = storeToRefs(session);

const scale = ref(1);
const clickThrough = ref(false);
const petVisible = ref(true);

const authMode = ref<"login" | "register">("login");
const username = ref("");
const password = ref("");
const nickname = ref("");
const acceptCode = ref("");

const gender = ref<"male" | "female">("female");
const hairstyleId = ref("default");
const hairColorId = ref("black");
const outfitId = ref("casual");

const statusText = computed(() => {
  if (!isLoggedIn.value) return "未登录";
  if (!hasCharacter.value) return "已登录，待创建角色";
  if (!binding.value) return "已有角色，待绑定搭档";
  return "已绑定搭档";
});

onMounted(async () => {
  const state = await loadPetState();
  scale.value = state.scale;
  clickThrough.value = state.clickThrough;
  await session.bootstrap();
});

async function submitAuth() {
  if (authMode.value === "login") {
    await session.login(username.value.trim(), password.value);
  } else {
    await session.register(
      username.value.trim(),
      password.value,
      nickname.value.trim() || username.value.trim(),
    );
  }
  password.value = "";
}

async function submitCharacter() {
  await session.createCharacter({
    gender: gender.value,
    hairstyleId: hairstyleId.value,
    hairColorId: hairColorId.value,
    outfitId: outfitId.value,
    resourceVersion: "v1",
  });
}

async function triggerAction(actionId: ActionId) {
  await emitAction(actionId);
}

async function onScaleChange() {
  await emitScale(scale.value);
  await savePetState({ scale: scale.value });
}

async function onClickThroughChange() {
  await emitClickThrough(clickThrough.value);
  await savePetState({ clickThrough: clickThrough.value });
}

async function togglePetVisible() {
  petVisible.value = !petVisible.value;
  await setPetVisible(petVisible.value);
}
</script>

<template>
  <main class="panel">
    <header>
      <h1>TwoGether</h1>
      <p>控制面板 · {{ statusText }}</p>
    </header>

    <p v-if="error" class="error">{{ error }}</p>
    <p v-if="!bootstrapped || loading" class="hint">加载中…</p>

    <section v-if="bootstrapped && !isLoggedIn">
      <h2>{{ authMode === "login" ? "登录" : "注册" }}</h2>
      <label class="field">
        <span>用户名</span>
        <input v-model="username" autocomplete="username" />
      </label>
      <label class="field">
        <span>密码</span>
        <input v-model="password" type="password" autocomplete="current-password" />
      </label>
      <label v-if="authMode === 'register'" class="field">
        <span>昵称</span>
        <input v-model="nickname" />
      </label>
      <div class="actions">
        <button type="button" :disabled="loading" @click="submitAuth">
          {{ authMode === "login" ? "登录" : "注册" }}
        </button>
        <button
          type="button"
          class="secondary"
          @click="authMode = authMode === 'login' ? 'register' : 'login'"
        >
          {{ authMode === "login" ? "去注册" : "去登录" }}
        </button>
      </div>
      <p class="hint">请先 `pnpm docker:up` 启动后端（默认 http://127.0.0.1:3000）。</p>
    </section>

    <section v-else-if="bootstrapped && isLoggedIn && !hasCharacter">
      <h2>创建角色</h2>
      <p class="hint">欢迎，{{ user?.nickname }}。先创建你的桌面角色。</p>
      <label class="field">
        <span>性别</span>
        <select v-model="gender">
          <option value="female">女</option>
          <option value="male">男</option>
        </select>
      </label>
      <label class="field">
        <span>发型</span>
        <input v-model="hairstyleId" />
      </label>
      <label class="field">
        <span>发色</span>
        <input v-model="hairColorId" />
      </label>
      <label class="field">
        <span>服装</span>
        <input v-model="outfitId" />
      </label>
      <div class="actions">
        <button type="button" :disabled="loading" @click="submitCharacter">创建角色</button>
        <button type="button" class="secondary" @click="session.logout()">退出登录</button>
      </div>
    </section>

    <template v-else-if="bootstrapped && isLoggedIn && hasCharacter">
      <section>
        <h2>账号</h2>
        <p class="hint">{{ user?.nickname }}（{{ user?.username }}）</p>
        <p class="hint">角色：{{ character?.gender }} / {{ character?.appearance.outfitId }}</p>
        <button type="button" class="secondary" @click="session.logout()">退出登录</button>
      </section>

      <section>
        <h2>搭档绑定</h2>
        <template v-if="binding">
          <p class="hint">已绑定搭档用户 ID：{{ binding.partnerUserId }}</p>
          <p v-if="partner" class="hint">
            搭档角色：{{ partner.gender }} / {{ partner.appearance.outfitId }}
          </p>
          <button type="button" class="danger" :disabled="loading" @click="session.clearBinding()">
            解除绑定
          </button>
        </template>
        <template v-else>
          <div class="actions">
            <button type="button" :disabled="loading" @click="session.createInvite()">
              生成邀请码
            </button>
          </div>
          <p v-if="lastInviteCode" class="invite">邀请码：{{ lastInviteCode }}</p>
          <label class="field">
            <span>输入邀请码</span>
            <input v-model="acceptCode" placeholder="粘贴对方邀请码" />
          </label>
          <button
            type="button"
            :disabled="loading || !acceptCode.trim()"
            @click="session.acceptInvite(acceptCode.trim())"
          >
            接受邀请
          </button>
        </template>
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
          <span>鼠标穿透</span>
          <input v-model="clickThrough" type="checkbox" @change="onClickThroughChange" />
        </label>
        <button type="button" class="secondary" @click="togglePetVisible">
          {{ petVisible ? "隐藏角色窗口" : "显示角色窗口" }}
        </button>
      </section>
    </template>

    <footer>
      <p>提示：拖动角色移动位置；双击角色可打开本面板。</p>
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

.error {
  margin-top: 12px;
  color: #b42318;
  font-size: 13px;
}

.invite {
  margin-top: 12px;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: 0.08em;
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

.field {
  display: grid;
  gap: 6px;
  margin-bottom: 12px;
  font-size: 14px;
}

.field input,
.field select {
  border: 1px solid #c9d4e2;
  border-radius: 8px;
  padding: 10px 12px;
  font: inherit;
  background: #fff;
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

button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

button.secondary {
  background: #44566c;
}

button.danger {
  background: #b42318;
}

.row {
  display: grid;
  grid-template-columns: 88px 1fr 48px;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  font-size: 14px;
}

em {
  font-style: normal;
  text-align: right;
  color: #5b6b7c;
}
</style>
