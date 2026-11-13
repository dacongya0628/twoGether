"use strict";
const $ = (selector) => document.querySelector(selector);
const api = "/api/v1/admin";
let token = sessionStorage.getItem("twogether-admin") || "";
let state, selectedId = "", editingAction = "", editingRelease = "", working = false;
let previewUrls = [], previewTimer, previewIndex = 0, previewRunning = false, previewRequest = 0;
let noticeTimer;

/** Announce success or failure without replacing the user's in-progress form. */
function notify(message, error = false) {
  clearTimeout(noticeTimer);
  $("#notice").textContent = message;
  $("#notice").className = `show${error ? " error" : ""}`;
  noticeTimer = setTimeout(() => { $("#notice").className = ""; }, error ? 9000 : 4500);
}

/** Issue authenticated requests, retaining forms when a request fails. */
async function request(path, method = "GET", body) {
  const response = await fetch(api + path, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, cache: "no-store" });
  const json = await response.json().catch(() => ({}));
  if (response.status === 401 && path !== "/login") logout();
  if (!response.ok) throw new Error(json.error?.message || `请求失败（${response.status}）`);
  return json.data;
}

/** Show upload progress for large animation archives and desktop installers. */
function upload(path, form) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", api + path);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.timeout = 10 * 60_000;
    $("#progress").hidden = false;
    $("#progress").value = 0;
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) $("#progress").value = event.loaded / event.total * 100; };
    xhr.onload = () => {
      let json = {};
      try { json = JSON.parse(xhr.responseText); } catch { /* Nginx can return an HTML upload error. */ }
      if (xhr.status === 401) logout();
      if (xhr.status >= 200 && xhr.status < 300) resolve(json.data);
      else reject(new Error(json.error?.message || (xhr.status === 413 ? "上传文件过大，请检查 Nginx 上传限制" : `上传失败（${xhr.status}）`)));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error("上传连接中断，请重试"));
    xhr.onloadend = () => { $("#progress").hidden = true; };
    xhr.send(form);
  });
}

/** Prevent overlapping mutations and keep disabled controls in their original state. */
async function run(callback) {
  if (working) return;
  working = true;
  const buttons = [...document.querySelectorAll("button:not(:disabled)")];
  buttons.forEach((button) => { button.disabled = true; });
  try { await callback(); } catch (error) { notify(error.message, true); }
  finally { working = false; buttons.forEach((button) => { button.disabled = false; }); }
}

/** Drop the token and close editor dialogs on logout or session expiry. */
function logout() {
  token = "";
  sessionStorage.removeItem("twogether-admin");
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  $("#workspace").hidden = true;
  $("#login-view").hidden = false;
  $("#logout").hidden = true;
}

/** Build text-only DOM nodes so uploaded names and notes cannot inject markup. */
function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

/** Build a named command button. */
function command(label, handler, className = "") {
  const button = node("button", label, className);
  button.type = "button";
  button.addEventListener("click", handler);
  return button;
}

/** Resolve the currently selected editable character. */
function selectedCharacter() { return state.characters.find((item) => item.id === selectedId); }

/** Compare only published character data when reporting pending resource changes. */
function hasDraft() {
  const characters = state.characters.filter((item) => item.enabled).map((item) => ({ ...item, actions: item.actions.filter((action) => action.enabled) }));
  return JSON.stringify(characters) !== JSON.stringify(state.catalog.characters);
}

/** Fetch a fresh management snapshot after every successful mutation. */
async function refresh() {
  state = await request("/state");
  if (!selectedCharacter()) selectedId = state.characters[0]?.id || "";
  render();
  $("#workspace").hidden = false;
  $("#login-view").hidden = true;
  $("#logout").hidden = false;
}

/** Render character metadata, action cards and release history. */
function render() {
  $("#character-count").textContent = `${state.characters.length} 个角色`;
  $("#published-at").textContent = `已发布 ${state.catalog.characters.length} 个角色`;
  $("#draft-status").textContent = hasDraft() ? "有未发布修改" : "已与发布内容同步";
  $("#draft-status").className = `badge${hasDraft() ? " draft" : ""}`;
  const list = $("#character-list");
  list.replaceChildren();
  for (const character of state.characters) {
    const button = command("", () => { selectedId = character.id; render(); }, `character-row${selectedId === character.id ? " active" : ""}`);
    const preview = character.actions.find((item) => item.id === "idle")?.preview;
    if (preview) { const img = node("img"); img.src = preview; img.alt = ""; button.append(img); }
    const label = node("span", character.name);
    label.append(node("small", `${character.gender === "female" ? "女生" : "男生"} · ${character.enabled ? "已启用" : "已停用"}`));
    button.append(label);
    list.append(button);
  }
  const character = selectedCharacter();
  $("#character-empty").hidden = !!character;
  $("#character-editor").hidden = !character;
  if (character) {
    const form = $("#character-form");
    form.elements.id.value = character.id;
    form.elements.id.readOnly = true;
    form.elements.name.value = character.name;
    form.elements.gender.value = character.gender;
    form.elements.enabled.checked = character.enabled;
    $("#delete-character").hidden = false;
    $("#new-action").hidden = false;
    const actions = $("#action-list");
    actions.replaceChildren();
    if (!character.actions.length) actions.append(node("p", "还没有动作", "empty"));
    for (const action of character.actions) {
      const card = node("article", undefined, "action-card");
      const art = command("", () => openAction(action), "action-art");
      art.title = "预览和编辑";
      const image = node("img"); image.src = action.preview; image.alt = action.name; image.loading = "lazy"; art.append(image);
      const copy = node("div", undefined, "action-copy");
      copy.append(node("strong", action.name), node("p", `${action.frameCount} 帧 · ${action.fps} FPS · ${action.loop ? "循环" : "单次"} · ${action.enabled ? "启用" : "停用"}`));
      const commands = node("div", undefined, "commands");
      commands.append(command("编辑", () => openAction(action)), command("删除", () => run(async () => {
        if (!confirm(`删除「${action.name}」？发布后桌面端将同步移除该动作。`)) return;
        await request(`/characters/${selectedId}/actions/${action.id}`, "DELETE"); await refresh(); notify("动作已从草稿删除");
      }), "danger"));
      copy.append(commands); card.append(art, copy); actions.append(card);
    }
  }
  $("#latest-version").textContent = state.latest ? `当前更新版本 v${state.latest.version}` : "尚未发布安装包";
  const releases = $("#release-list"); releases.replaceChildren();
  if (!state.releases.length) releases.append(node("p", "暂无管理端上传的安装包", "empty"));
  for (const release of state.releases) {
    const row = node("article", undefined, "release");
    const meta = node("div");
    const current = state.latest?.platforms[release.platform]?.url.endsWith(release.url);
    meta.append(node("strong", `v${release.version}`), node("span", current ? "当前发布" : release.publishedAt ? "曾发布" : "未发布", `badge${release.publishedAt ? "" : " draft"}`), node("small", release.platform), node("small", new Date(release.createdAt).toLocaleString()));
    const copy = node("div"); copy.append(node("h2", release.title || "未设置更新标题"), node("p", release.notes || "暂无更新备注"));
    const commands = node("div", undefined, "commands");
    commands.append(command("编辑备注", () => openRelease(release)), command("发布更新", () => run(async () => {
      if (!confirm(`发布 v${release.version}（${release.platform}）？桌面端将按用户设置提示或自动安装。`)) return;
      await request(`/releases/${release.id}/publish`, "POST"); await refresh(); notify("版本更新已发布");
    }), "primary"));
    const link = node("a", "下载安装包"); link.href = release.url; link.setAttribute("download", ""); commands.append(link);
    row.append(meta, copy, commands); releases.append(row);
  }
  $("#instructions-form").elements.instructions.value = state.instructions;
}

/** Stop preview playback and release temporary image URLs. */
function clearPreview() {
  ++previewRequest;
  clearTimeout(previewTimer);
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls = []; previewIndex = 0; previewRunning = false;
  $("#action-preview").hidden = true; $("#action-preview").removeAttribute("src");
  $("#preview-empty").hidden = false; $("#preview-empty").textContent = "暂无预览";
  $(".play-icon").classList.remove("paused");
}

/** Play frame previews at the selected action rate. */
function tickPreview() {
  clearTimeout(previewTimer);
  if (!previewRunning || !previewUrls.length) return;
  $("#action-preview").src = previewUrls[previewIndex];
  const form = $("#action-form");
  if (previewIndex === previewUrls.length - 1 && !form.elements.loop.checked) {
    previewRunning = false; $(".play-icon").classList.remove("paused"); return;
  }
  previewIndex = (previewIndex + 1) % previewUrls.length;
  previewTimer = setTimeout(tickPreview, 1000 / Math.max(4, Number(form.elements.fps.value) || 24));
}

/** Decode a ZIP preview with bounded frame count and decompressed size. */
async function loadPreview(bytes, requestId) {
  if (requestId !== previewRequest) return;
  let total = 0, count = 0;
  const files = await new Promise((resolve, reject) => {
    fflate.unzip(new Uint8Array(bytes), { filter: (entry) => {
      if (entry.name.startsWith("__MACOSX/") || !/\.png$/i.test(entry.name)) return false;
      total += entry.originalSize;
      return ++count <= 512 && entry.originalSize <= 20 * 1024 * 1024 && total <= 512 * 1024 * 1024;
    } }, (error, result) => error ? reject(error) : resolve(result));
  });
  if (requestId !== previewRequest) return;
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!names.length) throw new Error("ZIP 中没有 PNG 帧");
  previewUrls = names.map((name) => URL.createObjectURL(new Blob([files[name]], { type: "image/png" })));
  $("#action-preview").hidden = false; $("#preview-empty").hidden = true;
  previewRunning = true; $(".play-icon").classList.add("paused"); tickPreview();
}

/** Open an action editor and preview its uploaded animation. */
function openAction(action) {
  clearPreview();
  editingAction = action?.id || "";
  const form = $("#action-form"); form.reset();
  form.elements.id.readOnly = !!action;
  form.elements.id.value = action?.id || "";
  form.elements.name.value = action?.name || "";
  form.elements.fps.value = action?.fps || 24;
  form.elements.loop.checked = action?.loop ?? false;
  form.elements.enabled.checked = action?.enabled ?? true;
  form.elements.file.required = !action;
  $("#action-dialog").showModal();
  if (action) {
    const requestId = previewRequest;
    fetch(action.url).then((response) => { if (!response.ok) throw new Error("预览下载失败"); return response.arrayBuffer(); }).then((bytes) => loadPreview(bytes, requestId)).catch((error) => { if (requestId === previewRequest) notify(error.message, true); });
  }
}

/** Open installer upload or edit existing release copy. */
function openRelease(release) {
  editingRelease = release?.id || "";
  const form = $("#release-form"); form.reset();
  for (const name of ["version", "platform", "title", "notes"]) if (release) form.elements[name].value = release[name];
  form.elements.version.readOnly = !!release;
  form.elements.platform.disabled = !!release;
  form.elements.file.required = !release;
  form.elements.signature.required = !release;
  form.querySelectorAll(".upload-field").forEach((field) => { field.hidden = !!release; });
  $("#release-dialog").showModal();
}

$("#login-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const result = await request("/login", "POST", { username: form.elements.username.value, password: form.elements.password.value });
  token = result.token; sessionStorage.setItem("twogether-admin", token); form.elements.password.value = ""; await refresh();
}); });
$("#logout").addEventListener("click", logout);
document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => {
  document.querySelectorAll(".view").forEach((view) => { view.hidden = view.id !== button.dataset.tab; });
  document.querySelectorAll("[data-tab]").forEach((tab) => { tab.classList.toggle("active", tab === button); if (tab === button) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current"); });
}));
document.querySelectorAll(".close-dialog").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
$("#action-dialog").addEventListener("close", clearPreview);
$("#new-character").addEventListener("click", () => {
  selectedId = ""; $("#character-editor").hidden = false; $("#character-empty").hidden = true;
  const form = $("#character-form"); form.reset(); form.elements.id.readOnly = false;
  $("#delete-character").hidden = true; $("#new-action").hidden = true; $("#action-list").replaceChildren(); form.elements.id.focus();
});
$("#character-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const id = form.elements.id.value;
  if (!selectedId && state.characters.some((item) => item.id === id)) throw new Error("该角色标识已存在");
  await request(`/characters/${id}`, "PUT", { name: form.elements.name.value, gender: form.elements.gender.value, enabled: form.elements.enabled.checked });
  selectedId = id; await refresh(); notify("角色已保存，发布后生效");
}); });
$("#delete-character").addEventListener("click", () => run(async () => {
  if (!confirm(`删除「${selectedCharacter().name}」及其动作？发布后生效。`)) return;
  await request(`/characters/${selectedId}`, "DELETE"); await refresh(); notify("角色已从草稿删除");
}));
$("#new-action").addEventListener("click", () => openAction());
$("#action-form").elements.file.addEventListener("change", (event) => {
  clearPreview(); const file = event.currentTarget.files[0], requestId = previewRequest;
  if (!file) return;
  if (file.size > 256 * 1024 * 1024) return notify("动作 ZIP 不能超过256MB", true);
  file.arrayBuffer().then((bytes) => loadPreview(bytes, requestId)).catch((error) => notify(error.message, true));
});
$("#preview-toggle").addEventListener("click", () => {
  if (!previewUrls.length) return;
  previewRunning = !previewRunning; $(".play-icon").classList.toggle("paused", previewRunning);
  if (previewRunning) tickPreview(); else clearTimeout(previewTimer);
});
$("#action-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const id = form.elements.id.value;
  if (!editingAction && selectedCharacter().actions.some((item) => item.id === id)) throw new Error("动作标识已存在，请编辑原动作");
  const file = form.elements.file.files[0];
  const metadata = { name: form.elements.name.value, fps: Number(form.elements.fps.value), loop: form.elements.loop.checked, enabled: form.elements.enabled.checked };
  if (file) {
    const data = new FormData(); data.set("file", file); for (const [key, value] of Object.entries(metadata)) data.set(key, String(value));
    await upload(`/characters/${selectedId}/actions/${id}/upload`, data);
  } else await request(`/characters/${selectedId}/actions/${id}`, "PUT", metadata);
  $("#action-dialog").close(); await refresh(); notify("动作已保存，发布后生效");
}); });
$("#publish-content").addEventListener("click", () => run(async () => {
  if (!confirm("发布当前角色和动作？在线桌面端将在10分钟内自动同步，也可手动同步。")) return;
  await request("/publish", "POST"); await refresh(); notify("角色资源已发布");
}));
$("#new-release").addEventListener("click", () => openRelease());
$("#release-form").elements.sigFile.addEventListener("change", async (event) => {
  const file = event.currentTarget.files[0];
  if (file && file.size <= 4096) $("#release-form").elements.signature.value = (await file.text()).trim();
  else if (file) notify("签名文件超过4KB", true);
});
$("#release-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  if (editingRelease) await request(`/releases/${editingRelease}`, "PUT", { title: form.elements.title.value, notes: form.elements.notes.value });
  else {
    const data = new FormData(form); data.delete("sigFile");
    if (form.elements.file.files[0].size > 512 * 1024 * 1024) throw new Error("安装包不能超过512MB");
    await upload("/releases", data);
  }
  $("#release-dialog").close(); await refresh(); notify("版本已保存，点击发布更新后生效");
}); });
$("#instructions-form").addEventListener("submit", (event) => { event.preventDefault(); const instructions = event.currentTarget.elements.instructions.value; run(async () => {
  await request("/instructions", "PUT", { instructions }); await refresh(); notify("安装说明已发布");
}); });
if (token) run(refresh);
