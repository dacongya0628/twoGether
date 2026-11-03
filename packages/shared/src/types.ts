import type { CHARACTER_ACTIONS } from "./constants";

export type CharacterActionId = (typeof CHARACTER_ACTIONS)[number];

export interface HealthResponse {
  status: "ok" | "degraded";
  database: "up" | "down";
  timestamp: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
}
