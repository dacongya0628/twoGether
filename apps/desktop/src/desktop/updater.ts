import { isTauri } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import { emitTo } from "@tauri-apps/api/event";
import { IS_TEST_BUILD } from "../api/client";

export type UpdateMode = "confirm" | "auto";
export interface UpdateProgress {
  stage: "idle" | "checking" | "confirming" | "downloading" | "installing" | "restarting" | "current" | "cancelled" | "unavailable" | "error";
  version: string;
  downloaded: number;
  total: number | null;
  error: string;
}

export const EVENT_UPDATE_PROGRESS = "twogether://update/progress";
export const EVENT_UPDATE_REQUEST = "twogether://update/request";
export const EVENT_UPDATE_QUERY = "twogether://update/query";
export const EMPTY_UPDATE_PROGRESS: UpdateProgress = { stage: "idle", version: "", downloaded: 0, total: null, error: "" };
let progress: UpdateProgress = { ...EMPTY_UPDATE_PROGRESS };
let running: Promise<"current" | "cancelled" | "installed" | "unavailable"> | undefined;

/** Replay the current state when the panel opens during a startup update. */
export async function publishUpdateProgress(): Promise<void> {
  await emitTo("panel", EVENT_UPDATE_PROGRESS, { ...progress }).catch(() => {});
}

/** Publish stage transitions and throttled download byte counts to the panel. */
function report(patch: Partial<UpdateProgress>): void {
  progress = { ...progress, ...patch };
  void publishUpdateProgress();
}

/** Keep startup and manual requests in one operation owned by the character window. */
export function checkForUpdate(mode: UpdateMode): Promise<"current" | "cancelled" | "installed" | "unavailable"> {
  if (running) return running;
  running = runUpdate(mode).finally(() => { running = undefined; });
  return running;
}

/** Separate signed download from installation so each stage has honest progress and errors. */
async function runUpdate(mode: UpdateMode): Promise<"current" | "cancelled" | "installed" | "unavailable"> {
  report({ ...EMPTY_UPDATE_PROGRESS, stage: "checking" });
  if (IS_TEST_BUILD || !isTauri()) {
    report({ stage: "unavailable", error: IS_TEST_BUILD ? "测试版请使用独立测试安装包更新" : "" });
    return "unavailable";
  }
  let update: Awaited<ReturnType<typeof check>> = null;
  try {
    update = await check({ timeout: 30_000 });
    if (!update) {
      report({ stage: "current" });
      return "current";
    }
    report({ stage: "confirming", version: update.version });
    if (mode === "confirm" && !await ask(`发现新版本 ${update.version}\n\n${update.body ?? ""}\n\n现在下载并安装吗？`, {
      title: "TwoGether 更新", kind: "info", okLabel: "安装", cancelLabel: "稍后",
    })) {
      report({ stage: "cancelled" });
      return "cancelled";
    }
    report({ stage: "downloading" });
    let lastReport = 0;
    await update.download((event) => {
      if (event.event === "Started") {
        const length = event.data.contentLength;
        report({ downloaded: 0, total: length && length > 0 ? length : null });
      } else if (event.event === "Progress") {
        progress.downloaded += event.data.chunkLength;
        if (Date.now() - lastReport >= 100) {
          lastReport = Date.now();
          report({});
        }
      } else report({});
    }, { timeout: 15 * 60_000 });
    report({ stage: "installing" });
    await update.install();
    report({ stage: "restarting" });
    await relaunch();
    return "installed";
  } catch (error) {
    const stage = progress.stage === "installing" ? "安装失败" : progress.stage === "restarting" ? "重启失败，请手动重启应用" : progress.stage === "downloading" ? "下载或签名校验失败" : "检查更新失败";
    const detail = error instanceof Error ? error.message : String(error);
    report({ stage: "error", error: `${stage}：${detail.slice(0, 240)}` });
    throw error;
  } finally {
    await update?.close().catch(() => {});
  }
}
