import { Injectable, NotFoundException, Optional } from "@nestjs/common";
import type { Response } from "express";
import { ContentService } from "../admin/content.service";

/** Keep live response handles in memory; business event records are stored in MySQL. */
@Injectable()
export class InboxHub {
  private readonly clients = new Map<string, Map<Response, { characterId: string; actionIds: string[]; images: boolean }>>();
  private readonly receiptClients = new Map<string, Set<Response>>();

  constructor(@Optional() private readonly content?: ContentService) {}

  /** Watch one receipt hash, keeping proxies alive until read or disconnected. */
  subscribeReceipt(hash: string, res: Response): () => void {
    let clients = this.receiptClients.get(hash);
    if (!clients) this.receiptClients.set(hash, clients = new Set());
    clients.add(res);
    const timer = setInterval(() => {
      try { res.write(": heartbeat\n\n"); }
      catch { res.destroy(); }
    }, 25_000);
    timer.unref();
    const close = () => {
      clearInterval(timer);
      clients.delete(res);
      if (!clients.size) this.receiptClients.delete(hash);
      res.off("close", close);
    };
    res.once("close", close);
    return close;
  }

  /** Notify only this message's watchers after its read timestamp is persisted. */
  publishReceipt(hash: string, status: "read" | "liked" = "read", keepOpen = false): void {
    const clients = this.receiptClients.get(hash);
    if (!clients) return;
    for (const res of [...clients]) {
      if (res.destroyed || res.writableEnded) continue;
      try {
        const frame = `data: ${JSON.stringify({ status })}\n\n`;
        if (keepOpen) res.write(frame);
        else res.end(frame);
      }
      catch { res.destroy(); }
    }
  }

  /** Register an SSE client for a short code. */
  async subscribe(code: string, res: Response, characterId: string = "male", actionIds = ["idle"], user?: { enabled: boolean; grants: { characterId: string }[] } | null, images = false): Promise<void> {
    const character = (await this.content?.catalog())?.characters.find((item) => item.id === characterId);
    if (character?.restricted && (!user?.enabled || !user.grants.some((grant) => grant.characterId === characterId))) throw new NotFoundException("角色不存在或未获授权");
    if (res.destroyed) return;
    const key = code.toUpperCase();
    let set = this.clients.get(key);
    if (!set) {
      set = new Map();
      this.clients.set(key, set);
    }
    const supported = character?.actions.map((item) => item.id) ?? (characterId === "male" ? ["idle", "wave", "heart"] : characterId === "female" ? ["idle", "wave"] : []);
    set.set(res, { characterId, actionIds: supported.filter((id) => actionIds.includes(id)), images });
  }

  /** Remove an SSE client when the connection closes. */
  unsubscribe(code: string, res: Response): void {
    const key = code.toUpperCase();
    const set = this.clients.get(key);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) this.clients.delete(key);
  }

  /** Report the latest connected pet's selected character and supported actions. */
  async status(code: string) {
    const catalog = await this.content?.catalog();
    const set = this.clients.get(code.toUpperCase());
    const client = set ? [...set.values()].pop() : undefined;
    const characterId = client?.characterId ?? null;
    const character = catalog?.characters.find((item) => item.id === characterId);
    const names: Record<string, string> = { idle: "待机", wave: "挥手", heart: "比心" };
    return {
      online: characterId !== null,
      imageReady: !!client?.images,
      characterId,
      characterName: character?.name ?? (characterId === "female" ? "女生" : characterId === "male" ? "男生" : characterId),
      actionIds: client?.actionIds ?? [],
      actions: (client?.actionIds ?? []).map((id) => ({ id, name: character?.actions.find((item) => item.id === id)?.name ?? names[id] ?? id })),
    };
  }

  /** Push a JSON payload to all listeners; returns delivered client count. */
  publish(code: string, data: Record<string, unknown>): number {
    const set = this.clients.get(code.toUpperCase());
    if (!set || set.size === 0) return 0;

    const payload = `data: ${JSON.stringify(data)}\n\n`;
    let delivered = 0;
    for (const [res, client] of [...set.entries()]) {
      if (res.destroyed || res.writableEnded) { set.delete(res); continue; }
      if (data.type === "image" && !client.images) continue;
      if (data.type === "action" && !client.actionIds.includes(String(data.actionId))) continue;
      try {
        res.write(payload);
        delivered += 1;
      } catch {
        set.delete(res);
      }
    }
    if (set.size === 0) this.clients.delete(code.toUpperCase());
    return delivered;
  }
}
