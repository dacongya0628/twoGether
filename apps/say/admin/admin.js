"use strict";
const $ = (selector) => document.querySelector(selector);
const api = "/api/v1/admin";
let token = sessionStorage.getItem("twogether-admin") || "";
let state, selectedId = "", editingCharacter = "", editingAction = "", editingRelease = "", working = false;
let quoteScope = "", editingQuote = -1;
const platformNames = { "windows-x86_64": "Windows x64", "darwin-universal": "macOS 通用版", "darwin-aarch64": "macOS Apple Silicon（旧版）", "darwin-x86_64": "macOS Intel（旧版）", "linux-x86_64": "Linux x64" };
let previewUrls = [], previewTimer, previewIndex = 0, previewRunning = false, previewRequest = 0;
let previewController, previewCancel, previewLoading = false;
let noticeTimer;
const contactUrls = {};
let users = [], editingUser = "", userSearchRequest = 0;
let editingApplication = "", applicationSearchRequest = 0;
let applicationStream, applicationReconnectTimer, applicationRetryDelay = 1000, applicationSummaryKey = "";
const accessNames = { public: "公开", request: "可申请", invite: "仅邀请" };
const applicationNames = { pending: "待审核", approved: "已通过", rejected: "已拒绝" };
const resourcePreviews = new Map();
let libraryOpen = true, characterPage = 0, characterOrder = null, draggedCharacter = "";

/** Keep browsing separate from action editing, retaining filters when returning. */
function openCharacterWorkspace(characterId) {
  closeAction(); selectedId = characterId; libraryOpen = false; render();
}

/** Move within the entire draft order, never a filtered subset. */
function moveCharacter(from, to) {
  if (!characterOrder || from === to) return;
  const ids = [...characterOrder], index = ids.indexOf(from), target = ids.indexOf(to);
  if (index < 0 || target < 0) return;
  ids.splice(index, 1); ids.splice(target, 0, from); characterOrder = ids; renderCharacterLibrary();
}

/** Render paginated metadata and thumbnails; sorting always exposes the complete list. */
function renderCharacterLibrary() {
  const sorting = !!characterOrder, query = $("#character-search").value.trim().toLocaleLowerCase();
  const all = sorting ? characterOrder.map((id) => state.characters.find((item) => item.id === id)).filter(Boolean) : state.characters;
  const filtered = sorting ? all : all.filter((item) => (!query || `${item.name} ${item.id}`.toLocaleLowerCase().includes(query))
    && (!$("#character-gender").value || item.gender === $("#character-gender").value)
    && (!$("#character-access").value || (item.accessMode || (item.restricted ? "invite" : "public")) === $("#character-access").value)
    && (!$("#character-enabled").value || String(item.enabled) === $("#character-enabled").value));
  const pages = Math.max(1, Math.ceil(filtered.length / 12));
  characterPage = Math.min(characterPage, pages - 1);
  $("#character-count").textContent = `${state.characters.length} 个`;
  $("#character-page-info").textContent = sorting ? `${all.length} 个角色 · 排序中` : `共 ${filtered.length} 个 · ${characterPage + 1} / ${pages} 页`;
  $("#character-page-prev").disabled = sorting || characterPage === 0;
  $("#character-page-next").disabled = sorting || characterPage + 1 >= pages;
  $("#sort-characters").hidden = sorting; $("#sort-characters").disabled = state.characters.length < 2;
  $("#cancel-character-order").hidden = !sorting; $("#save-character-order").hidden = !sorting;
  $("#new-character").disabled = sorting;
  $("#character-filters").querySelectorAll("input, select").forEach((input) => { input.disabled = sorting; });
  $("#library-draft-status").textContent = hasDraft() ? "有未发布修改" : "已与发布内容同步";
  $("#library-draft-status").className = `badge${hasDraft() ? " draft" : ""}`;
  document.querySelectorAll("[data-publish-content]").forEach((button) => { button.disabled = sorting || !hasDraft(); });
  const list = $("#character-list"); list.replaceChildren();
  if (!filtered.length) {
    const empty = node("div", undefined, "empty library-empty");
    empty.append(node("strong", all.length ? "没有匹配的角色" : "还没有角色"));
    empty.append(command(all.length ? "清空筛选" : "新增角色", () => {
      if (!all.length) return openCharacter();
      $("#character-filters").querySelectorAll("input, select").forEach((input) => { input.value = ""; }); characterPage = 0; renderCharacterLibrary();
    })); list.append(empty);
  }
  for (const character of sorting ? filtered : filtered.slice(characterPage * 12, (characterPage + 1) * 12)) {
    const row = node("article", undefined, "library-character"); row.dataset.characterId = character.id;
    const button = command("", () => { if (!sorting) openCharacterWorkspace(character.id); }, "character-row");
    button.disabled = sorting; button.setAttribute("aria-label", `管理${character.name}`);
    const art = node("span", undefined, `library-art ${character.gender}`);
    const preview = character.actions.find((item) => item.id === (character.defaultActionId ?? "idle"))?.preview;
    if (preview) { const image = node("img"); image.alt = ""; image.loading = "lazy"; adminPreview(image, preview); art.append(image); }
    else art.append(icon("users"));
    art.append(node("span", character.enabled ? "已启用" : "已停用", `badge${character.enabled ? "" : " neutral"}`));
    const copy = node("span", undefined, "library-copy");
    copy.append(node("strong", character.name), node("small", `${character.id} · ${character.gender === "female" ? "女生" : "男生"}`), node("small", `${accessNames[character.accessMode] || (character.restricted ? "仅邀请" : "公开")} · ${character.actions.length} 个动作`));
    button.append(art, copy); row.append(button);
    if (sorting) {
      row.draggable = true;
      row.addEventListener("dragstart", (event) => { draggedCharacter = character.id; event.dataTransfer.setData("text/plain", character.id); });
      row.addEventListener("dragover", (event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; });
      row.addEventListener("drop", (event) => { event.preventDefault(); moveCharacter(draggedCharacter, character.id); draggedCharacter = ""; });
      const index = all.indexOf(character), controls = node("div", undefined, "library-order");
      controls.append(node("span", `${index + 1}`));
      for (const [label, offset, symbol] of [["上移", -1, "arrow-up"], ["下移", 1, "arrow-down"]]) {
        const control = command("", () => moveCharacter(character.id, all[index + offset]?.id), "icon");
        control.append(icon(symbol));
        control.title = label; control.setAttribute("aria-label", `${label}${character.name}`); control.disabled = !all[index + offset]; controls.append(control);
      }
      row.append(controls);
    }
    list.append(row);
  }
}

/** Load draft artwork with the administrator credential while keeping immutable previews reusable. */
function adminPreview(image, path) {
  image.removeAttribute("src");
  image.dataset.resource = path;
  const filename = path?.match(/^\/downloads\/content\/([a-f0-9]{64}\.png)$/)?.[1];
  if (!filename) return;
  if (!resourcePreviews.has(path)) resourcePreviews.set(path, fetch(`${api}/files/${filename}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" }).then(async (response) => {
    if (!response.ok) throw new Error("预览加载失败");
    return URL.createObjectURL(await response.blob());
  }).catch(() => { resourcePreviews.delete(path); return ""; }));
  resourcePreviews.get(path).then((url) => { if (url && image.dataset.resource === path && token) image.src = url; });
}

/** Format reported companion milliseconds for the admin user table. */
function formatCompanionMs(ms) {
  const value = Math.max(0, Math.floor(Number(ms) || 0));
  const hours = Math.floor(value / 3_600_000);
  const minutes = Math.floor((value % 3_600_000) / 60_000);
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分`;
  const seconds = Math.floor((value % 60_000) / 1000);
  return `${seconds} 秒`;
}

/** Map stored platform codes to a short Chinese label. */
function platformLabel(platform) {
  if (platform === "windows") return "Windows";
  if (platform === "macos") return "macOS";
  return platform ? "未知" : "—";
}

/** Search at most one hundred installations without exposing private credentials. */
async function refreshUsers() {
  const requestId = ++userSearchRequest;
  const result = await request(`/users?search=${encodeURIComponent($("#user-search").elements.search.value.trim())}`);
  if (requestId !== userSearchRequest) return;
  users = result;
  $("#user-count").textContent = result.length === 100 ? "显示最近连接的100位用户，可输入用户码精确查找" : `${result.length} 位用户`;
  const list = $("#user-list"); list.replaceChildren();
  if (!users.length) {
    const row = node("tr"), cell = node("td", "暂无匹配用户"); cell.colSpan = 13; row.append(cell); list.append(row);
  }
  for (const user of users) {
    const row = node("tr");
    row.append(node("td", user.code, "user-code"), node("td", user.nickname));
    const online = node("td"); online.append(node("span", user.online ? "在线" : "离线", `badge${user.online ? "" : " neutral"}`)); row.append(online);
    row.append(node("td", platformLabel(user.platform)), node("td", user.appVersion || "—"), node("td", `${user.usageDays ?? 0} 天`), node("td", formatCompanionMs(user.totalCompanionMs)));
    const status = node("td"); status.append(node("span", user.enabled ? "允许" : "停用", `badge${user.enabled ? "" : " neutral"}`)); row.append(status);
    const note = node("td", user.adminNote || "—", "user-note"); if (user.adminNote) note.title = user.adminNote;
    row.append(node("td", String(user.grants.length)), node("td", new Date(user.createdAt).toLocaleString()), node("td", new Date(user.lastSeenAt).toLocaleString()), note);
    const actions = node("td"); actions.append(command("编辑", () => openUser(user), "", "edit")); row.append(actions); list.append(row);
  }
}

/** Edit a user's grants and single administrator note independently from publishing character content. */
function openUser(user) {
  editingUser = user.id;
  $("#user-dialog-title").textContent = user.nickname;
  $("#user-dialog-code").textContent = user.code;
  $("#user-dialog-installed").textContent = `安装时间：${new Date(user.createdAt).toLocaleString()}`;
  $("#user-form").elements.enabled.checked = user.enabled;
  $("#user-form").elements.adminNote.value = user.adminNote || "";
  const grants = $("#user-grants"); grants.replaceChildren();
  const characters = [...new Map([...state.catalog.characters, ...state.characters].map((character) => [character.id, character])).values()];
  for (const character of characters) {
    const label = node("label", undefined, "user-grant");
    const input = node("input"); input.type = "checkbox"; input.name = "characterIds"; input.value = character.id;
    input.checked = user.grants.some((grant) => grant.characterId === character.id);
    label.append(input, node("span", `${character.name} · ${accessNames[character.accessMode] || (character.restricted ? "仅邀请" : "公开")}`)); grants.append(label);
  }
  if (!characters.length) grants.append(node("p", "还没有可授权的角色", "muted"));
  $("#user-dialog").showModal();
}

/** Render a compact, escaped review queue without exposing installation credentials. */
async function refreshApplications() {
  const requestId = ++applicationSearchRequest, form = $("#application-search");
  const applications = await request(`/users/applications?status=${encodeURIComponent(form.elements.status.value)}&search=${encodeURIComponent(form.elements.search.value.trim())}`);
  if (requestId !== applicationSearchRequest) return;
  $("#application-count").textContent = applications.length === 100 ? "当前显示100条，请按用户筛选；待审核按申请先后排列" : `${applications.length} 条申请`;
  const list = $("#application-list"); list.replaceChildren();
  if (!applications.length) { const row = node("tr"), cell = node("td", "暂无申请"); cell.colSpan = 6; row.append(cell); list.append(row); }
  for (const item of applications) {
    const row = node("tr"), user = node("td"), status = node("td"), actions = node("td");
    user.append(node("strong", item.user.nickname), node("p", item.user.code, "muted user-code"));
    status.append(node("span", applicationNames[item.status] || item.status, `badge${item.status === "pending" ? " draft" : ""}`));
    const reason = node("td", item.reason || "未填写", "application-copy"); reason.title = item.reason;
    row.append(user, node("td", item.characterName), reason, status, node("td", new Date(item.updatedAt).toLocaleString()));
    actions.append(command(item.status === "pending" ? "审核" : "查看", () => openApplication(item), "", "edit")); row.append(actions); list.append(row);
  }
}

/** Render pushed counts independently of search filters and in-progress editing forms. */
async function renderApplicationSummary(summary) {
  const count = Number(summary.count) || 0, key = `${count}:${summary.updatedAt || ""}`;
  const badge = $("#pending-application-count"), alert = $("#application-alert");
  badge.textContent = count > 99 ? "99+" : String(count); badge.hidden = !count;
  badge.title = `${count} 条待审核申请`;
  alert.textContent = `${count} 条申请待审核`; alert.hidden = !count;
  document.title = count ? `（${count} 条待审核）TwoGether 管理端` : "TwoGether 管理端";
  if (key !== applicationSummaryKey) {
    if (count) notify(`有 ${count} 条角色申请待审核`);
    if (!$("#users").hidden && !$("#user-applications").hidden && !working && !$("#application-dialog").open) void refreshApplications().catch(() => {});
  }
  applicationSummaryKey = key;
}

/** Keep the administrator credential in a header while consuming the private SSE stream. */
function startApplicationNotifications() {
  if (applicationStream || !token) return;
  clearTimeout(applicationReconnectTimer);
  const session = token, controller = new AbortController();
  applicationStream = controller;
  void (async () => {
    let reader, idleTimer;
    /** Reconnect a stalled proxy connection when even heartbeat bytes stop arriving. */
    const resetIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => controller.abort(), 60_000); };
    try {
      resetIdle();
      const response = await fetch(`${api}/users/applications/events`, { headers: { Authorization: `Bearer ${session}`, Accept: "text/event-stream" }, cache: "no-store", signal: controller.signal });
      if (response.status === 401) { if (session === token && applicationStream === controller) logout(); return; }
      if (!response.ok || !response.body || !response.headers.get("Content-Type")?.includes("text/event-stream")) throw new Error("申请通知连接失败");
      reader = response.body.getReader();
      const decoder = new TextDecoder(); let buffer = "";
      while (applicationStream === controller && session === token) {
        const { done, value } = await reader.read();
        if (done) break;
        resetIdle();
        buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
        let boundary;
        while ((boundary = buffer.indexOf("\n\n")) !== -1) {
          const lines = buffer.slice(0, boundary).split("\n"); buffer = buffer.slice(boundary + 2);
          if (lines.find(line => line.startsWith("event:"))?.slice(6).trim() !== "applications") continue;
          let summary;
          try { summary = JSON.parse(lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n")); }
          catch { continue; }
          if (!Number.isInteger(summary?.count) || summary.count < 0) continue;
          if (applicationStream !== controller || session !== token) return;
          applicationRetryDelay = 1000;
          await renderApplicationSummary(summary);
        }
        if (buffer.length > 65_536) throw new Error("申请通知格式错误");
      }
    } catch { /* Connection snapshots recover missed applications after network failures. */ }
    finally {
      clearTimeout(idleTimer);
      await reader?.cancel().catch(() => {});
      if (applicationStream === controller && session === token) {
        applicationStream = undefined;
        applicationReconnectTimer = setTimeout(startApplicationNotifications, applicationRetryDelay);
        applicationRetryDelay = Math.min(30_000, applicationRetryDelay * 2);
      }
    }
  })();
}

/** Keep the requested role, applicant and decision together in one review dialog. */
function openApplication(item) {
  editingApplication = item.id;
  $("#application-user").textContent = `${item.user.nickname} · ${item.user.code}${item.user.enabled ? "" : " · 用户已停用"}`;
  $("#application-character").textContent = item.characterName;
  $("#application-reason").textContent = item.reason || "未填写申请说明";
  const form = $("#application-form"); form.reset();
  form.elements.status.value = item.status === "pending" ? "approved" : item.status;
  form.elements.reviewNote.value = item.reviewNote;
  form.elements.status.disabled = form.elements.reviewNote.disabled = item.status !== "pending";
  form.querySelector('[type="submit"]').hidden = item.status !== "pending";
  $("#application-dialog").showModal();
}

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

/** Keep upload and server processing visible in the same modal until the operation finishes. */
function showProgress(title, detail, percent) {
  $("#progress-title").textContent = title;
  $("#progress-detail").textContent = detail;
  if (percent === undefined) $("#progress").removeAttribute("value");
  else $("#progress").value = percent;
  $("#progress-value").textContent = percent === undefined ? "处理中" : `${Math.floor(percent)}%`;
  if (!$("#progress-dialog").open) $("#progress-dialog").showModal();
}
$("#progress-dialog").addEventListener("cancel", (event) => event.preventDefault());

/** Show upload progress for large animation archives and desktop installers. */
function upload(path, form, title = "上传文件") {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", api + path);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.timeout = 10 * 60_000;
    showProgress(title, "正在上传文件", 0);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) showProgress(title, `已上传 ${(event.loaded / 1024 / 1024).toFixed(1)} / ${(event.total / 1024 / 1024).toFixed(1)} MB`, event.loaded / event.total * 100); };
    xhr.upload.onload = () => showProgress(title, "上传完成，服务器正在校验并保存");
    xhr.onload = () => {
      let json = {};
      try { json = JSON.parse(xhr.responseText); } catch { /* Nginx can return an HTML upload error. */ }
      if (xhr.status === 401) logout();
      if (xhr.status >= 200 && xhr.status < 300) resolve(json.data);
      else reject(new Error(json.error?.message || (xhr.status === 413 ? "上传文件过大，请检查 Nginx 上传限制" : `上传失败（${xhr.status}）`)));
    };
    xhr.onerror = xhr.ontimeout = () => reject(new Error("上传连接中断，请重试"));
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
  finally {
    $("#progress-dialog").close();
    $("#session-view").hidden = true;
    if ($("#workspace").hidden) $("#login-view").hidden = false;
    working = false; buttons.forEach((button) => { button.disabled = false; });
    $("#new-action").disabled = !state?.characters.some((item) => item.id === selectedId);
    $("#preview-toggle").disabled = previewLoading || (!previewUrls.length && !editingAction && !$("#action-form").elements.file.files[0]);
    document.querySelectorAll("[data-publish-content]").forEach((button) => { button.disabled = !!characterOrder || !state || !hasDraft(); });
    if (state && libraryOpen) renderCharacterLibrary();
    for (const field of ["wechatQr", "qqQr"]) $(`[data-contact="${field}"] .contact-remove`).disabled = $(`#developer-${field}`).hidden && !$("#developer-form").elements[field].files[0];
    if (!$("#action-form").hidden) {
      const form = $("#action-form");
      form.elements.isDefault.disabled = !!editingAction && editingAction === (selectedCharacter()?.defaultActionId ?? "idle");
      updateDefaultPlayback();
    }
  }
}

/** Drop the token and close editor dialogs on logout or session expiry. */
function logout() {
  const stream = applicationStream; applicationStream = undefined; stream?.abort();
  clearTimeout(applicationReconnectTimer); applicationRetryDelay = 1000; applicationSummaryKey = "";
  $("#pending-application-count").hidden = true; $("#application-alert").hidden = true; document.title = "TwoGether 管理端";
  closeAction();
  token = "";
  for (const preview of resourcePreviews.values()) preview.then((url) => { if (url) URL.revokeObjectURL(url); });
  resourcePreviews.clear();
  userSearchRequest++; users = []; $("#user-list").replaceChildren();
  applicationSearchRequest++; $("#application-list").replaceChildren();
  $("#invitation-code").value = "";
  $("#account-form").reset();
  sessionStorage.removeItem("twogether-admin");
  document.querySelectorAll("dialog[open]").forEach((dialog) => dialog.close());
  $("#workspace").hidden = true;
  $("#session-view").hidden = true;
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

/** Reuse the same Lucide icons as the desktop control panel. */
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "glyph"); svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", `./icons.svg#${name}`); svg.append(use);
  return svg;
}

/** Build a named command button with an optional familiar icon. */
function command(label, handler, className = "", iconName = "") {
  const button = node("button", label, className);
  button.type = "button";
  if (iconName) button.prepend(icon(iconName));
  button.addEventListener("click", handler);
  return button;
}

/** Resolve the currently selected editable character. */
function selectedCharacter() { return state.characters.find((item) => item.id === selectedId); }

/** Compare only published character data when reporting pending resource changes. */
function hasDraft() {
  const characters = state.characters.filter((item) => item.enabled).map((item) => ({ ...item, actions: item.actions.filter((action) => action.enabled) }));
  const fields = ["id", "name", "gender", "enabled", "restricted", "accessMode", "defaultActionId", "shareQuotes", "actions", "fps", "loop", "sha256", "url", "preview", "frameCount"];
  return JSON.stringify(characters, fields) !== JSON.stringify(state.catalog.characters, fields) || JSON.stringify(state.shareQuotes ?? []) !== JSON.stringify(state.catalog.shareQuotes ?? []);
}

/** Name the actual pending changes because both publication buttons commit the same draft. */
function publicationLabel() {
  const characters = state.characters.filter((item) => item.enabled).map((item) => ({ ...item, actions: item.actions.filter((action) => action.enabled) }));
  const fields = ["id", "name", "gender", "enabled", "restricted", "accessMode", "defaultActionId", "actions", "fps", "loop", "sha256", "url", "preview", "frameCount"];
  const labels = [];
  if (JSON.stringify(characters, fields) !== JSON.stringify(state.catalog.characters, fields)) labels.push("角色与动作");
  if (JSON.stringify(state.shareQuotes ?? []) !== JSON.stringify(state.catalog.shareQuotes ?? []) || characters.some((item) => JSON.stringify(item.shareQuotes ?? []) !== JSON.stringify(state.catalog.characters.find((character) => character.id === item.id)?.shareQuotes ?? []))) labels.push("分享语录");
  return labels.join("、") || "资源";
}

/** Fetch a fresh management snapshot after every successful mutation. */
async function refresh() {
  const [snapshot, account] = await Promise.all([request("/state"), request("/account")]);
  state = snapshot;
  $("#admin-username").textContent = account.username;
  $("#account-form").elements.username.value = account.username;
  if (!selectedCharacter()) selectedId = state.characters[0]?.id || "";
  render();
  $("#workspace").hidden = false;
  $("#login-view").hidden = true;
  $("#logout").hidden = false;
  startApplicationNotifications();
}

/** Render character metadata, action cards and release history. */
function render() {
  $("#character-count").textContent = `${state.characters.length} 个角色`;
  $("#published-at").textContent = `已发布 ${state.catalog.characters.length} 个角色`;
  $("#draft-status").textContent = hasDraft() ? "有未发布修改" : "已与发布内容同步";
  $("#draft-status").className = `badge${hasDraft() ? " draft" : ""}`;
  document.querySelectorAll("[data-publish-content]").forEach((button) => { button.disabled = !hasDraft(); });
  renderQuotes();
  renderHoliday();
  if (!selectedCharacter()) libraryOpen = true;
  $("#characters").classList.toggle("library-open", libraryOpen);
  renderCharacterLibrary();
  const character = selectedCharacter();
  $("#characters").classList.toggle("no-characters", !character);
  $("#character-empty").hidden = !!character;
  $("#character-editor").hidden = !character;
  $("#selected-character-summary").hidden = !character;
  $("#new-action").disabled = !character;
  if (character) {
    $("#character-editor").dataset.gender = character.gender;
    $("#selected-character-name").textContent = character.name;
    $("#character-kind").textContent = character.gender === "female" ? "女生" : "男生";
    $("#character-kind").className = `badge${character.gender === "female" ? " draft" : " neutral"}`;
    $("#selected-character-info").textContent = `${character.id} · ${accessNames[character.accessMode] || (character.restricted ? "仅邀请" : "公开")} · ${character.enabled ? "已启用" : "已停用"}`;
    $("#action-count").textContent = `${character.actions.length} 个`;
    const preview = character.actions.find((item) => item.id === (character.defaultActionId ?? "idle"))?.preview;
    $("#character-preview").hidden = !preview;
    if (preview) adminPreview($("#character-preview"), preview);
    else $("#character-preview").removeAttribute("src");
    const actions = $("#action-list");
    actions.replaceChildren();
    if (!character.actions.length) actions.append(node("p", "还没有动作", "empty"));
    for (const action of character.actions) {
      const card = command("", () => openAction(action), `action-card ${character.gender}`);
      card.dataset.actionId = action.id; card.setAttribute("aria-label", `编辑${action.name}`);
      const art = node("span", undefined, "action-art");
      const image = node("img"); adminPreview(image, action.preview); image.alt = ""; image.loading = "lazy"; art.append(image);
      const isDefault = action.id === (character.defaultActionId ?? "idle");
      art.append(node("span", isDefault ? "默认" : action.enabled ? "已启用" : "已停用", `badge${isDefault ? " draft" : action.enabled ? "" : " neutral"}`));
      const copy = node("span", undefined, "action-copy");
      copy.append(node("strong", action.name), node("small", `${action.frameCount} 帧 · ${action.fps} FPS · ${action.loop ? "循环" : "单次"}`));
      card.append(art, copy); actions.append(card);
    }
    const action = character.actions.find((item) => item.id === editingAction) || character.actions.find((item) => item.id === (character.defaultActionId ?? "idle")) || character.actions[0];
    if (action && !libraryOpen) openAction(action); else closeAction();
  } else closeAction();
  $("#latest-version").textContent = state.latest ? "各平台独立发布" : "尚未发布安装包";
  const platforms = $("#platform-list"); platforms.replaceChildren();
  for (const [platform, name] of Object.entries(platformNames)) {
    if (platform === "darwin-aarch64" || platform === "darwin-x86_64") continue;
    const item = node("div", undefined, "platform-item");
    const copy = node("div", undefined, "platform-copy");
    const published = platform === "darwin-universal" ? state.latest?.installers?.[platform] : state.latest?.platforms[platform];
    const target = platform === "darwin-universal" ? "darwin-aarch64" : platform;
    const artifact = state.latest?.platforms[target];
    const pending = state.releases.some((release) => release.platform === platform && !release.publishedAt);
    copy.append(node("strong", name), node("span", published ? `已发布 v${artifact?.version ?? state.latest.version}` : pending ? "待发布" : "未上传", `badge${published ? "" : pending ? " draft" : " neutral"}`));
    const commands = node("div", undefined, "commands");
    if (published) { const link = node("a", "下载安装包", "button"); link.prepend(icon("download")); link.href = published.url; link.setAttribute("download", ""); commands.append(link); }
    const current = state.releases.find((release) => release.platform === platform && release.version === (artifact?.version ?? state.latest?.version) && artifact?.url.endsWith(release.url));
    if (current) commands.append(command("替换安装包", () => openRelease(current, true), "", "upload"));
    if (commands.childElementCount) copy.append(commands);
    item.append(icon(platform.startsWith("windows") ? "monitor" : "laptop"), copy); platforms.append(item);
  }
  $("#release-count").textContent = `${state.releases.length} 条`;
  const releases = $("#release-list"); releases.replaceChildren();
  if (!state.releases.length) releases.append(node("p", "暂无管理端上传的安装包", "empty"));
  for (const release of state.releases) {
    const row = node("article", undefined, "release");
    const meta = node("div");
    const target = release.platform === "darwin-universal" ? "darwin-aarch64" : release.platform;
    const artifact = state.latest?.platforms[target];
    const current = (artifact?.version ?? state.latest?.version) === release.version && artifact?.url.endsWith(release.url);
    const changed = current && (artifact.title !== release.title || artifact.notes !== [release.title, release.notes].filter(Boolean).join("\n\n") || artifact.instructions !== (release.instructions || state.defaultInstructions[release.platform]));
    meta.append(node("strong", `v${release.version}`), node("span", changed ? "有未发布修改" : current ? "当前发布" : release.publishedAt ? "曾发布" : "未发布", `badge${changed || !release.publishedAt ? " draft" : ""}`), node("small", platformNames[release.platform] || release.platform), node("small", new Date(release.createdAt).toLocaleString()));
    const copy = node("div"); copy.append(node("h2", release.title || "未设置更新标题"), node("p", release.notes || "暂无更新备注"));
    const commands = node("div", undefined, "commands");
    commands.append(command("编辑或替换", () => openRelease(release), "", "edit"), command("发布更新", () => run(async () => {
      if (!confirm(`发布 v${release.version}（${release.platform}）？桌面端将按用户设置提示或自动安装。`)) return;
      showProgress("发布安装包更新", `正在发布 v${release.version} · ${platformNames[release.platform] || release.platform}`);
      await request(`/releases/${release.id}/publish`, "POST"); await refresh(); notify(`安装包更新已发布：v${release.version} · ${platformNames[release.platform] || release.platform}`);
    }), "primary", "upload"));
    commands.append(command("删除", () => run(async () => {
      if (!confirm(`删除 v${release.version}（${platformNames[release.platform] || release.platform}）？如果是当前版本，将同时撤下对应下载和自动更新入口；未被引用的文件将从磁盘删除。`)) return;
      showProgress("删除安装包记录", "正在撤下下载入口并清理文件");
      await request(`/releases/${release.id}`, "DELETE"); await refresh(); notify("安装包记录已删除，未被引用的文件已清理");
    }), "danger", "trash"));
    const link = node("a", release.platform.startsWith("darwin") && !release.installerUrl ? "下载更新包" : "下载安装包", "button"); link.prepend(icon("download")); link.href = release.installerUrl || release.url; link.setAttribute("download", ""); commands.append(link);
    row.append(meta, copy, commands); releases.append(row);
  }
  const developerForm = $("#developer-form");
  developerForm.elements.name.value = state.developer.name;
  developerForm.elements.email.value = state.developer.email;
  for (const field of ["wechatQr", "qqQr"]) {
    if (!developerForm.elements[field].files[0] && developerForm.elements[`remove${field}`].value !== "true") {
      renderContact(field, state.developer[field], state.developer[field] ? "已发布" : "未设置二维码");
    }
  }
}

/** Keep each contact image, filename and remove command aligned with its draft. */
function renderContact(field, src, filename) {
  if (contactUrls[field]) { URL.revokeObjectURL(contactUrls[field]); delete contactUrls[field]; }
  if (src.startsWith("blob:")) contactUrls[field] = src;
  const container = $(`[data-contact="${field}"]`), image = $(`#developer-${field}`);
  image.hidden = !src;
  if (src) image.src = src; else image.removeAttribute("src");
  container.querySelector(".contact-empty").hidden = !!src;
  container.querySelector(".contact-file").textContent = filename;
  container.querySelector(".contact-picker span").textContent = src ? "更换图片" : "选择图片";
  container.querySelector(".contact-remove").disabled = !src;
}

/** Decode the selected contact image and show field-specific size errors before upload. */
async function previewContact(field) {
  const form = $("#developer-form"), input = form.elements[field], file = input.files[0];
  const error = $(`[data-contact="${field}"] .contact-error`);
  input.setCustomValidity(""); error.hidden = true;
  if (!file) {
    const removed = form.elements[`remove${field}`].value === "true";
    renderContact(field, removed ? "" : state.developer[field], removed ? "保存后移除" : state.developer[field] ? "已发布" : "未设置二维码");
    return;
  }
  let url;
  try {
    if (!/\.(png|jpe?g)$/i.test(file.name)) throw new Error("请选择 JPG 或 PNG 图片");
    if (file.size > 1024 * 1024) throw new Error("图片不能超过 1MB");
    url = URL.createObjectURL(file);
    const image = new Image(); image.src = url;
    try { await image.decode(); } catch { throw new Error("无法读取图片，请重新导出为 JPG 或 PNG"); }
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 2048 || image.naturalHeight > 2048) throw new Error(`当前尺寸 ${image.naturalWidth}×${image.naturalHeight}px，宽高均不能超过 2048px`);
    if (input.files[0] !== file) { URL.revokeObjectURL(url); return; }
    form.elements[`remove${field}`].value = "false";
    renderContact(field, url, `${file.name} · ${image.naturalWidth}×${image.naturalHeight}px`);
  } catch (cause) {
    if (url) URL.revokeObjectURL(url);
    if (input.files[0] !== file) return;
    input.setCustomValidity(cause.message); error.textContent = cause.message; error.hidden = false;
    $(`[data-contact="${field}"] .contact-remove`).disabled = false;
  }
}

/** Stop preview playback and release temporary image URLs. */
function clearPreview() {
  ++previewRequest;
  previewController?.abort(); previewController = undefined;
  previewCancel?.(); previewCancel = undefined; previewLoading = false;
  clearTimeout(previewTimer);
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls = []; previewIndex = 0; previewRunning = false;
  $("#action-preview").hidden = true; $("#action-preview").removeAttribute("src"); delete $("#action-preview").dataset.resource;
  $("#preview-empty").hidden = false; $("#preview-empty").textContent = "暂无预览";
  $(".play-icon").classList.remove("paused");
  $("#preview-toggle").disabled = true;
}

/** Show only the small cover until the administrator requests animation playback. */
function showPreviewCover() {
  const file = $("#action-form").elements.file.files[0];
  const action = state && selectedCharacter()?.actions.find((item) => item.id === editingAction);
  if (file) $("#preview-empty").textContent = "本地动作预览";
  else if (action?.preview) {
    adminPreview($("#action-preview"), action.preview);
    $("#action-preview").hidden = false; $("#preview-empty").hidden = true;
  }
  $("#preview-toggle").disabled = working || (file ? file.size > 256 * 1024 * 1024 : !action);
}

/** Download one animation on demand, cancelling obsolete requests when the selection changes. */
async function playPreview() {
  if (previewLoading) return;
  const file = $("#action-form").elements.file.files[0];
  const action = selectedCharacter()?.actions.find((item) => item.id === editingAction);
  if ((!file && !action) || (file && file.size > 256 * 1024 * 1024)) return;
  const requestId = previewRequest;
  previewLoading = true; $("#preview-toggle").disabled = true;
  $("#action-preview").hidden = true; delete $("#action-preview").dataset.resource;
  $("#preview-empty").hidden = false; $("#preview-empty").textContent = "正在加载动作…";
  const controller = previewController = new AbortController();
  try {
    let bytes;
    if (file) bytes = await file.arrayBuffer();
    else {
      const response = await fetch(`${api}/files/${action.sha256}.zip`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("预览下载失败");
      bytes = await response.arrayBuffer();
    }
    await loadPreview(bytes, requestId);
  } catch (error) {
    if (requestId !== previewRequest) return;
    $("#preview-empty").hidden = false; $("#preview-empty").textContent = "动作加载失败，请重试播放";
    notify(error.message, true);
  } finally {
    if (requestId === previewRequest) {
      previewController = undefined; previewLoading = false;
      $("#preview-toggle").disabled = working;
    }
  }
}

/** Play frame previews at the selected action rate. */
function tickPreview() {
  clearTimeout(previewTimer);
  if (!previewRunning || !previewUrls.length) return;
  $("#action-preview").src = previewUrls[previewIndex];
  const form = $("#action-form");
  if (previewIndex === previewUrls.length - 1 && !form.elements.loop.checked) {
    previewIndex = 0;
    previewRunning = false; $(".play-icon").classList.remove("paused"); return;
  }
  previewIndex = (previewIndex + 1) % previewUrls.length;
  previewTimer = setTimeout(tickPreview, 1000 / Math.max(4, Number(form.elements.fps.value) || 24));
}

/** Decode a ZIP preview with bounded frame count and decompressed size. */
async function loadPreview(bytes, requestId) {
  if (requestId !== previewRequest) return;
  let total = 0, count = 0;
  let cancel;
  let files;
  try { files = await new Promise((resolve, reject) => {
    const terminate = fflate.unzip(new Uint8Array(bytes), { filter: (entry) => {
      if (entry.name.startsWith("__MACOSX/") || !/\.png$/i.test(entry.name)) return false;
      total += entry.originalSize;
      return ++count <= 512 && entry.originalSize <= 20 * 1024 * 1024 && total <= 512 * 1024 * 1024;
    } }, (error, result) => error ? reject(error) : resolve(result));
    previewCancel = cancel = () => { terminate(); resolve(null); };
  }); } finally { if (previewCancel === cancel) previewCancel = undefined; }
  if (!files || requestId !== previewRequest) return;
  const names = Object.keys(files).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  if (!names.length) throw new Error("ZIP 中没有 PNG 帧");
  previewUrls = names.map((name) => URL.createObjectURL(new Blob([files[name]], { type: "image/png" })));
  $("#action-preview").hidden = false; $("#preview-empty").hidden = true;
  $("#preview-toggle").disabled = false;
  previewRunning = true; $(".play-icon").classList.add("paused"); tickPreview();
}

/** Clear the inline action inspector and stop its preview. */
function closeAction() {
  clearPreview(); editingAction = "";
  $("#action-form").hidden = true; $("#inspector-empty").hidden = false;
  document.querySelectorAll("[data-action-id]").forEach((item) => { item.classList.remove("active"); item.setAttribute("aria-pressed", "false"); });
}

/** Select an action in the inspector without downloading its animation archive. */
function openAction(action) {
  if (!selectedCharacter()) return;
  clearPreview();
  editingAction = action?.id || "";
  $("#action-character-name").textContent = selectedCharacter().name;
  $("#action-dialog-title").textContent = action ? action.name : "上传动作";
  const form = $("#action-form"); form.reset();
  form.elements.id.readOnly = !!action;
  form.elements.id.value = action?.id || "";
  form.elements.name.value = action?.name || "";
  form.elements.fps.value = action?.fps || 24;
  form.elements.loop.checked = action?.loop ?? false;
  form.elements.enabled.checked = action?.enabled ?? true;
  form.elements.isDefault.checked = action ? action.id === (selectedCharacter().defaultActionId ?? "idle") : !selectedCharacter().actions.length;
  form.elements.isDefault.disabled = !!action && form.elements.isDefault.checked;
  updateDefaultPlayback();
  form.elements.file.required = !action;
  $("#action-form").hidden = false; $("#inspector-empty").hidden = true;
  $("#delete-action").hidden = !action;
  document.querySelectorAll("[data-action-id]").forEach((item) => {
    const active = item.dataset.actionId === editingAction;
    item.classList.toggle("active", active); item.setAttribute("aria-pressed", String(active));
  });
  showPreviewCover();
}

/** Keep the selected default enabled and looping while editing its playback settings. */
function updateDefaultPlayback() {
  const form = $("#action-form");
  const isDefault = form.elements.isDefault.checked;
  if (isDefault) { form.elements.loop.checked = true; form.elements.enabled.checked = true; }
  form.elements.loop.disabled = isDefault;
  form.elements.enabled.disabled = isDefault;
}

/** Edit character details without losing the current selection when cancelling. */
function openCharacter(character) {
  editingCharacter = character?.id || "";
  const form = $("#character-form"); form.reset();
  form.elements.id.value = character?.id || "";
  form.elements.id.readOnly = !!character;
  form.elements.name.value = character?.name || "";
  form.elements.gender.value = character?.gender || "male";
  form.elements.enabled.checked = character?.enabled ?? true;
  form.elements.accessMode.value = character?.accessMode || (character?.restricted ? "invite" : "public");
  $("#character-invitation").hidden = !character || form.elements.accessMode.value !== "invite";
  $("#invitation-result").hidden = true; $("#invitation-code").value = ""; $("#invitation-status").textContent = "";
  $("#delete-character").hidden = !character;
  $("#character-dialog-title").textContent = character ? "编辑角色" : "新增角色";
  $("#character-dialog").showModal(); form.elements.name.focus();
}

/** Match the file picker to the updater artifact required by the chosen platform. */
function updateReleaseFileType() {
  const form = $("#release-form");
  const platform = form.elements.platform.value;
  form.elements.instructions.placeholder = state.defaultInstructions[platform] || "";
  const extension = platform.startsWith("windows") ? ".exe" : platform.startsWith("darwin") ? ".app.tar.gz" : ".AppImage.tar.gz";
  form.elements.file.accept = extension;
  const replacing = form.elements.file.required || !!form.elements.file.files[0];
  form.elements.installer.required = replacing && platform === "darwin-universal";
  form.elements.installer.disabled = platform !== "darwin-universal";
  $("#mac-installer-field").hidden = platform !== "darwin-universal";
  form.elements.signature.required = replacing;
  $("#release-file-label").textContent = `${platformNames[platform]} ${platform.startsWith("windows") ? "安装包" : "更新包"}（${extension}）`;
}

/** Open installer upload or edit existing release copy. */
function openRelease(release, replace = false) {
  editingRelease = release?.id || "";
  const form = $("#release-form"); form.reset();
  clearReleaseSignature();
  $("#release-dialog-title").textContent = replace ? "替换安装包" : release ? "编辑或替换安装包" : "上传版本";
  $(".signature-details").open = false;
  for (const name of ["version", "platform", "title", "notes", "instructions"]) if (release) form.elements[name].value = release[name] || "";
  form.elements.version.readOnly = !!release;
  form.elements.platform.disabled = !!release;
  form.elements.file.required = !release || replace;
  form.elements.signature.required = !release;
  updateReleaseFileType();
  $("#release-dialog").showModal();
}

/** Require a matching signature after the selected update artifact changes. */
function clearReleaseSignature() {
  const form = $("#release-form");
  form.elements.sigFile.value = "";
  form.elements.sigFile.setCustomValidity("");
  form.elements.signature.value = "";
}

$("#login-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const result = await request("/login", "POST", { username: form.elements.username.value, password: form.elements.password.value });
  token = result.token; sessionStorage.setItem("twogether-admin", token); form.elements.password.value = ""; await refresh();
}); });
$("#logout").addEventListener("click", logout);
$("#account-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const body = Object.fromEntries(new FormData(form));
  if (body.newPassword !== body.confirmPassword) throw new Error("两次输入的新密码不一致");
  const account = await request("/account", "PUT", body);
  logout();
  $("#login-form").elements.username.value = account.username;
  $("#login-form").elements.password.value = "";
  $("#login-form").elements.password.focus();
  notify("账号设置已保存，请使用新账号密码重新登录");
}); });
document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => {
  if (button.dataset.tab !== "characters") { clearPreview(); showPreviewCover(); }
  $("#page-heading").textContent = button.querySelector("span").textContent;
  document.querySelectorAll(".view").forEach((view) => { view.hidden = view.id !== button.dataset.tab; });
  document.querySelectorAll("[data-tab]").forEach((tab) => { tab.classList.toggle("active", tab === button); if (tab === button) tab.setAttribute("aria-current", "page"); else tab.removeAttribute("aria-current"); });
  if (button.dataset.tab === "users") run(async () => { await Promise.all([refresh(), $("#user-applications").hidden ? refreshUsers() : refreshApplications()]); });
}));
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { clearPreview(); showPreviewCover(); }
  else if (token && !applicationStream) startApplicationNotifications();
});
$("#application-alert").addEventListener("click", () => {
  if (working) return;
  $("#application-search").reset();
  $("#user-accounts").hidden = true; $("#user-applications").hidden = false;
  document.querySelectorAll("[data-user-view]").forEach((item) => { const active = item.dataset.userView === "applications"; item.classList.toggle("active", active); item.setAttribute("aria-pressed", String(active)); });
  document.querySelector('[data-tab="users"]').click();
});
$("#user-search").addEventListener("submit", (event) => { event.preventDefault(); run(refreshUsers); });
document.querySelectorAll("[data-user-view]").forEach((button) => button.addEventListener("click", () => {
  const applications = button.dataset.userView === "applications";
  $("#user-accounts").hidden = applications; $("#user-applications").hidden = !applications;
  document.querySelectorAll("[data-user-view]").forEach((item) => { item.classList.toggle("active", item === button); item.setAttribute("aria-pressed", String(item === button)); });
  run(applications ? refreshApplications : refreshUsers);
}));
$("#application-search").addEventListener("submit", (event) => { event.preventDefault(); run(refreshApplications); });
$("#application-search").elements.status.addEventListener("change", () => run(refreshApplications));
$("#application-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  await request(`/users/applications/${encodeURIComponent(editingApplication)}`, "PUT", { status: form.elements.status.value, reviewNote: form.elements.reviewNote.value });
  $("#application-dialog").close(); await Promise.all([refreshApplications(), refreshUsers()]); notify("审核已保存，桌面端联网后同步");
}); });
$("#user-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  await request(`/users/${encodeURIComponent(editingUser)}`, "PUT", { enabled: form.elements.enabled.checked, characterIds: new FormData(form).getAll("characterIds"), adminNote: form.elements.adminNote.value });
  $("#user-dialog").close(); await refreshUsers(); notify("用户信息已保存");
}); });
/** Clear only the administrator note without changing grants. */
$("#clear-user-note").addEventListener("click", () => run(async () => {
  if (!editingUser) return;
  const form = $("#user-form");
  if (!form.elements.adminNote.value.trim()) { notify("当前没有备注"); return; }
  if (!confirm("删除该用户的管理员备注？")) return;
  await request(`/users/${encodeURIComponent(editingUser)}/note`, "DELETE");
  form.elements.adminNote.value = "";
  await refreshUsers();
  notify("备注已删除");
}));
/** Permanently remove the selected desktop identity after confirmation. */
$("#delete-user").addEventListener("click", () => run(async () => {
  if (!editingUser) return;
  const code = $("#user-dialog-code").textContent || "";
  const name = $("#user-dialog-title").textContent || "该用户";
  if (!confirm(`删除用户「${name}」（${code}）？授权与申请记录一并删除且不可恢复；该设备下次联网会重新登记。`)) return;
  await request(`/users/${encodeURIComponent(editingUser)}`, "DELETE");
  $("#user-dialog").close();
  editingUser = "";
  await refreshUsers();
  notify("用户已删除");
}));
document.querySelectorAll(".close-dialog").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
$("#cancel-action").addEventListener("click", () => {
  const action = selectedCharacter()?.actions.find((item) => item.id === editingAction);
  if (action) openAction(action); else closeAction();
});
$("#back-to-library").addEventListener("click", () => { closeAction(); libraryOpen = true; render(); });
$("#character-filters").addEventListener("input", () => { characterPage = 0; renderCharacterLibrary(); });
$("#character-page-prev").addEventListener("click", () => { characterPage--; renderCharacterLibrary(); });
$("#character-page-next").addEventListener("click", () => { characterPage++; renderCharacterLibrary(); });
$("#sort-characters").addEventListener("click", () => { characterOrder = state.characters.map((item) => item.id); renderCharacterLibrary(); });
$("#cancel-character-order").addEventListener("click", () => { characterOrder = null; renderCharacterLibrary(); });
$("#save-character-order").addEventListener("click", () => run(async () => {
  await request("/character-order", "PUT", { characterIds: characterOrder }); characterOrder = null; await refresh(); notify("角色顺序已保存，发布后同步到各端");
}));
$("#new-character").addEventListener("click", () => openCharacter());
$("#empty-new-character").addEventListener("click", () => openCharacter());
$("#edit-character").addEventListener("click", () => openCharacter(selectedCharacter()));
$("#character-form").elements.accessMode.addEventListener("change", () => {
  $("#character-invitation").hidden = !editingCharacter || $("#character-form").elements.accessMode.value !== "invite";
});
$("#generate-invitation").addEventListener("click", () => run(async () => {
  if (state.characters.find((item) => item.id === editingCharacter)?.accessMode !== "invite") throw new Error("请先保存角色的仅邀请设置，再打开角色资料生成邀请码");
  const result = await request(`/users/invitations/${encodeURIComponent(editingCharacter)}`, "POST");
  $("#invitation-code").value = result.code; $("#invitation-result").hidden = false;
  $("#invitation-status").textContent = "新邀请码已生成，请复制给对方；角色发布为仅邀请后可提交申请。";
}));
$("#revoke-invitation").addEventListener("click", () => run(async () => {
  await request(`/users/invitations/${encodeURIComponent(editingCharacter)}`, "DELETE");
  $("#invitation-code").value = ""; $("#invitation-result").hidden = true; $("#invitation-status").textContent = "邀请码已停用，已有申请和授权保留。";
}));
$("#copy-invitation").addEventListener("click", () => run(async () => {
  try { await navigator.clipboard.writeText($("#invitation-code").value); notify("邀请码已复制"); }
  catch { $("#invitation-code").select(); notify("请复制选中的邀请码", true); }
}));
$("#character-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const id = form.elements.id.value;
  if (!editingCharacter && state.characters.some((item) => item.id === id)) throw new Error("该角色标识已存在");
  await request(`/characters/${id}`, "PUT", { name: form.elements.name.value, gender: form.elements.gender.value, enabled: form.elements.enabled.checked, accessMode: form.elements.accessMode.value });
  selectedId = id; $("#character-dialog").close(); await refresh(); notify("角色已保存，发布后生效");
}); });
/** Confirm deletion from either the character detail or its edit dialog. */
function deleteCharacter(characterId) { return run(async () => {
  const character = state.characters.find((item) => item.id === characterId);
  if (!character || !confirm(`删除「${character.name}」及其动作？发布后生效。`)) return;
  await request(`/characters/${character.id}`, "DELETE"); $("#character-dialog").close(); await refresh(); notify("角色已从草稿删除");
}); }
$("#delete-character").addEventListener("click", () => deleteCharacter(editingCharacter));
$("#remove-character").addEventListener("click", () => deleteCharacter(selectedId));
$("#new-action").addEventListener("click", () => openAction());
$("#action-form").elements.isDefault.addEventListener("change", updateDefaultPlayback);
$("#delete-action").addEventListener("click", () => run(async () => {
  const action = selectedCharacter()?.actions.find((item) => item.id === editingAction);
  if (!action || !confirm(`删除「${action.name}」？发布后桌面端将同步移除该动作。`)) return;
  await request(`/characters/${selectedId}/actions/${action.id}`, "DELETE"); closeAction(); await refresh(); notify("动作已从草稿删除");
}));
$("#action-form").elements.file.addEventListener("change", (event) => {
  clearPreview(); showPreviewCover();
  if (event.currentTarget.files[0]?.size > 256 * 1024 * 1024) notify("动作 ZIP 不能超过256MB", true);
});
$("#preview-toggle").addEventListener("click", () => {
  if (!previewUrls.length) { void playPreview(); return; }
  previewRunning = !previewRunning; $(".play-icon").classList.toggle("paused", previewRunning);
  if (previewRunning) tickPreview(); else clearTimeout(previewTimer);
});
$("#action-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const id = form.elements.id.value;
  if (!editingAction && selectedCharacter().actions.some((item) => item.id === id)) throw new Error("动作标识已存在，请编辑原动作");
  const file = form.elements.file.files[0];
  const metadata = { name: form.elements.name.value, fps: Number(form.elements.fps.value), loop: form.elements.loop.checked, enabled: form.elements.enabled.checked, isDefault: form.elements.isDefault.checked };
  if (file) {
    const data = new FormData(); data.set("file", file); for (const [key, value] of Object.entries(metadata)) data.set(key, String(value));
    await upload(`/characters/${selectedId}/actions/${id}/upload`, data, "上传动作素材");
  } else await request(`/characters/${selectedId}/actions/${id}`, "PUT", metadata);
  editingAction = id; await refresh(); notify("动作已保存，发布后生效");
}); });
/** Split pasted quotes using the selected delimiter while preserving sentence punctuation by default. */
function parseShareQuotes(value, separator = "newline") {
  const delimiters = { newline: /\r?\n/, comma: /[\r\n,，]+/, semicolon: /[\r\n;；]+/, pipe: /[\r\n|]+/ };
  return value.split(delimiters[separator] || delimiters.newline).map(line => line.trim()).filter(Boolean);
}
/** Read the selected draft without mixing common and character quotes. */
function selectedQuotes() { return (quoteScope ? state.characters.find((item) => item.id === quoteScope)?.shareQuotes : state.shareQuotes) ?? []; }
/** Render individual quotes using the same workbench controls as other resources. */
function renderQuotes() {
  if (quoteScope && !state.characters.some((item) => item.id === quoteScope)) quoteScope = "";
  const scope = $("#quote-scope"); scope.replaceChildren();
  const common = node("option", "公用语录"); common.value = ""; scope.append(common);
  for (const character of state.characters) { const option = node("option", character.name); option.value = character.id; scope.append(option); }
  scope.value = quoteScope;
  const quotes = selectedQuotes();
  $("#quote-count").textContent = `${quotes.length} 条`;
  $("#quote-fallback").textContent = quoteScope ? "未设置专属语录时使用公用语录" : "未设置公用语录时使用内置语录";
  $("#quote-draft-status").textContent = $("#draft-status").textContent;
  $("#quote-draft-status").className = $("#draft-status").className;
  const list = $("#quote-list"); list.replaceChildren();
  if (!quotes.length) list.append(node("p", "暂无语录", "empty"));
  quotes.forEach((quote, index) => {
    const row = node("article", undefined, "quote-row"); row.setAttribute("role", "listitem");
    const copy = node("p", quote, "quote-copy");
    const commands = node("div", undefined, "commands");
    const edit = command("", () => openQuote(index), "icon", "edit");
    edit.title = `编辑第${index + 1}条语录`; edit.setAttribute("aria-label", edit.title);
    const remove = command("", () => run(async () => {
      if (!confirm("删除这条语录？发布资源后生效。")) return;
      const next = [...selectedQuotes()]; next.splice(index, 1); await saveQuotes(next);
    }), "icon danger", "trash");
    remove.title = `删除第${index + 1}条语录`; remove.setAttribute("aria-label", remove.title);
    commands.append(edit, remove); row.append(node("span", String(index + 1), "quote-number"), copy, commands); list.append(row);
  });
}
/** Edit one quote or append a batch without replacing the other entries. */
function openQuote(index = -1) {
  editingQuote = index;
  const form = $("#share-quotes-form"); form.reset();
  form.elements.shareQuotes.value = index < 0 ? "" : selectedQuotes()[index];
  $("#quote-dialog-title").textContent = index < 0 ? "批量添加语录" : "编辑语录";
  $("#quote-dialog-scope").textContent = $("#quote-scope").selectedOptions[0].textContent;
  $("#quote-separator-field").hidden = index >= 0;
  $("#share-quotes-dialog").showModal();
}
/** Persist the chosen quote draft through the existing authenticated endpoints. */
async function saveQuotes(shareQuotes) {
  if (quoteScope) {
    const character = state.characters.find((item) => item.id === quoteScope);
    await request(`/characters/${quoteScope}`, "PUT", { name: character.name, gender: character.gender, enabled: character.enabled, accessMode: character.accessMode || (character.restricted ? "invite" : "public"), shareQuotes });
  } else await request("/share-quotes", "PUT", { shareQuotes });
  await refresh(); notify("语录已保存，发布后生效");
}
$("#quote-scope").addEventListener("change", (event) => { quoteScope = event.target.value; renderQuotes(); });
$("#add-quotes").addEventListener("click", () => openQuote());
$("#share-quotes-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  const next = [...selectedQuotes()];
  if (editingQuote >= 0) { const quote = form.elements.shareQuotes.value.trim(); if (!quote || /[\r\n]/.test(quote)) throw new Error("每条语录请使用一段文字，不要换行"); next[editingQuote] = quote; }
  else { const quotes = parseShareQuotes(form.elements.shareQuotes.value, form.elements.quoteSeparator.value); if (!quotes.length) throw new Error("请输入语录"); next.push(...quotes); }
  await saveQuotes(next); $("#share-quotes-dialog").close();
}); });
document.querySelectorAll("[data-publish-content]").forEach((button) => button.addEventListener("click", () => run(async () => {
  if (!hasDraft()) return;
  const label = publicationLabel();
  if (!confirm(`发布${label}？在线桌面端将自动同步更新。`)) return;
  showProgress(`发布${label}`, "正在保存发布内容并通知在线桌面端");
  await request("/publish", "POST"); await refresh(); notify(`${label}已发布`);
})));
$("#new-release").addEventListener("click", () => openRelease());
$("#release-form").elements.platform.addEventListener("change", () => { $("#release-form").elements.file.value = ""; $("#release-form").elements.installer.value = ""; clearReleaseSignature(); updateReleaseFileType(); });
$("#release-form").elements.file.addEventListener("change", () => { clearReleaseSignature(); updateReleaseFileType(); });
$("#release-form").elements.signature.addEventListener("invalid", () => { $(".signature-details").open = true; });
$("#release-form").elements.sigFile.addEventListener("change", async (event) => {
  const input = event.currentTarget, form = input.form, file = input.files[0];
  input.setCustomValidity("");
  form.elements.signature.value = "";
  if (!file) return;
  if (file.size > 4096) { input.setCustomValidity("签名文件超过4KB"); notify("签名文件超过4KB", true); return; }
  try {
    const signature = (await file.text()).trim();
    if (input.files[0] === file) form.elements.signature.value = signature;
  } catch {
    if (input.files[0] === file) notify("无法读取签名文件，请重新选择", true);
  }
});
$("#release-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {
  if (!editingRelease || form.elements.file.files[0]) {
    const data = new FormData(form); data.delete("sigFile");
    data.set("platform", form.elements.platform.value);
    if (form.elements.file.files[0].size > 512 * 1024 * 1024) throw new Error("安装包不能超过512MB");
    if (form.elements.installer.files[0]?.size > 512 * 1024 * 1024) throw new Error("DMG 安装包不能超过512MB");
    await upload("/releases", data, "上传安装包");
  } else await request(`/releases/${editingRelease}`, "PUT", { title: form.elements.title.value, notes: form.elements.notes.value, instructions: form.elements.instructions.value });
  $("#release-dialog").close(); await refresh(); notify("已保存，发布更新后生效");
}); });
for (const field of ["wechatQr", "qqQr"]) {
  $("#developer-form").elements[field].addEventListener("change", () => { void previewContact(field); });
  $(`[data-contact="${field}"] .contact-remove`).addEventListener("click", () => {
    const form = $("#developer-form");
    form.elements[field].value = ""; form.elements[field].setCustomValidity("");
    form.elements[`remove${field}`].value = "true";
    $(`[data-contact="${field}"] .contact-error`).hidden = true;
    renderContact(field, "", "保存后移除");
  });
}
/** 生成一行自定义节日编辑行。 */
function holidayCustomRow(item = { id: "", name: "", date: "", greetings: [] }) {
  const row = node("article", undefined, "holiday-custom");
  row.dataset.holidayCustomId = item.id || "";
  const name = node("input"); name.type = "text"; name.maxLength = 20; name.placeholder = "节日 / 纪念日名称"; name.value = item.name || ""; name.dataset.field = "name";
  const date = node("input"); date.type = "text"; date.maxLength = 5; date.placeholder = "MM-DD"; date.value = item.date || ""; date.dataset.field = "date";
  const remove = command("", () => { row.remove(); }, "icon danger", "trash"); remove.title = "删除自定义节日"; remove.setAttribute("aria-label", "删除自定义节日");
  const top = node("div", undefined, "holiday-custom-top"); top.append(name, date, remove);
  const greeting = node("textarea"); greeting.rows = 2; greeting.maxLength = 600; greeting.placeholder = "祝福语，每行一条；留空使用通用祝福"; greeting.value = (item.greetings || []).join("\n"); greeting.dataset.field = "greetings";
  row.append(top, greeting);
  return row;
}

/** 渲染节日祝福配置表单（内置节日与自定义节日）。 */
function renderHoliday() {
  const config = state.holidayGreeting || { enabled: false, time: "09:00", greetings: {}, customFestivals: [] };
  $("#holiday-enabled").checked = config.enabled === true;
  $("#holiday-time").value = config.time || "09:00";
  const builtin = $("#holiday-builtin-list");
  builtin.replaceChildren();
  for (const item of state.builtinHolidays || []) {
    const label = node("label");
    label.append(document.createTextNode(item.name));
    const textarea = node("textarea");
    textarea.rows = 2; textarea.maxLength = 600; textarea.dataset.holidayId = item.id;
    textarea.placeholder = item.example || "";
    textarea.value = (config.greetings?.[item.id] || []).join("\n");
    label.append(textarea); builtin.append(label);
  }
  const custom = $("#holiday-custom-list");
  custom.replaceChildren();
  for (const item of config.customFestivals || []) custom.append(holidayCustomRow(item));
  if (!(config.customFestivals || []).length) custom.append(node("p", "还没有自定义节日", "muted"));
}

/** 收集节日祝福表单为管理端配置 JSON。 */
function collectHoliday() {
  const greetings = {};
  for (const textarea of document.querySelectorAll("#holiday-builtin-list textarea")) {
    const lines = textarea.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length) greetings[textarea.dataset.holidayId] = lines;
  }
  const customFestivals = [];
  for (const row of document.querySelectorAll("#holiday-custom-list .holiday-custom")) {
    const name = row.querySelector('[data-field="name"]').value.trim();
    const date = row.querySelector('[data-field="date"]').value.trim();
    if (!name && !date) continue;
    if (!name || !/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) throw new Error("自定义节日需要填写名称和 MM-DD 格式日期");
    const lines = row.querySelector('[data-field="greetings"]').value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    customFestivals.push({ id: row.dataset.holidayCustomId || `custom_${crypto.randomUUID().slice(0, 8)}`, name, date, greetings: lines });
  }
  return { enabled: $("#holiday-enabled").checked, time: $("#holiday-time").value, greetings, customFestivals };
}

$("#holiday-add").addEventListener("click", () => {
  const list = $("#holiday-custom-list");
  list.querySelector(".muted")?.remove();
  list.append(holidayCustomRow());
});
$("#holiday-form").addEventListener("submit", (event) => { event.preventDefault(); run(async () => {
  await request("/holiday-greeting", "PUT", collectHoliday());
  await refresh();
  notify("节日祝福设置已保存");
}); });
$("#developer-form").addEventListener("submit", (event) => { event.preventDefault(); const form = event.currentTarget; run(async () => {  const data = new FormData(form);
  for (const field of ["wechatQr", "qqQr"]) {
    const file = form.elements[field].files[0];
    if (!file) data.delete(field);
    else if (file.size > 1024 * 1024) throw new Error("联系二维码不能超过1MB");
    data.set(`remove${field}`, form.elements[`remove${field}`].value);
  }
  await upload("/developer", data, "保存开发者信息"); form.reset(); await refresh(); notify("开发者信息已发布");
}); });
if (token) run(refresh);
else { $("#session-view").hidden = true; $("#login-view").hidden = false; }
