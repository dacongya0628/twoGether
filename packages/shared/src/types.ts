export interface HealthResponse {
  status: "ok" | "degraded";
  database: "up" | "down";
  timestamp: string;
}
