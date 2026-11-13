import { isTauri } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";

export type UpdateMode = "confirm" | "auto";

/** Check once and install a signed update according to the saved mode. */
export async function checkForUpdate(mode: UpdateMode): Promise<"current" | "cancelled" | "installed" | "unavailable"> {
  if (!isTauri()) return "unavailable";
  const update = await check();
  if (!update) return "current";

  if (mode === "confirm") {
    const accepted = await ask(`发现新版本 ${update.version}\n\n${update.body ?? ""}\n\n现在下载并安装吗？`, {
      title: "TwoGether 更新",
      kind: "info",
      okLabel: "安装",
      cancelLabel: "稍后",
    });
    if (!accepted) {
      await update.close();
      return "cancelled";
    }
  }

  await update.downloadAndInstall();
  await relaunch();
  return "installed";
}
