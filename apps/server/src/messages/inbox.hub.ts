import { Injectable } from "@nestjs/common";
import type { Response } from "express";

/** In-memory SSE fan-out; payloads are not stored. */
@Injectable()
export class InboxHub {
  private readonly clients = new Map<string, Set<Response>>();

  /** Register an SSE client for a short code. */
  subscribe(code: string, res: Response): void {
    const key = code.toUpperCase();
    let set = this.clients.get(key);
    if (!set) {
      set = new Set();
      this.clients.set(key, set);
    }
    set.add(res);
  }

  /** Remove an SSE client when the connection closes. */
  unsubscribe(code: string, res: Response): void {
    const key = code.toUpperCase();
    const set = this.clients.get(key);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) this.clients.delete(key);
  }

  /** Whether any desktop SSE client is listening for this code. */
  isOnline(code: string): boolean {
    const set = this.clients.get(code.toUpperCase());
    return !!set && set.size > 0;
  }

  /** Push a JSON payload to all listeners; returns delivered client count. */
  publish(code: string, data: Record<string, unknown>): number {
    const set = this.clients.get(code.toUpperCase());
    if (!set || set.size === 0) return 0;

    const payload = `data: ${JSON.stringify(data)}\n\n`;
    let delivered = 0;
    for (const res of [...set]) {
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
