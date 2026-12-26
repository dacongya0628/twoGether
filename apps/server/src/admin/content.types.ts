import type { HolidayGreetingRemote } from "@twogether/shared";

export interface ContentAction {
  id: string;
  name: string;
  fps: number;
  loop: boolean;
  enabled: boolean;
  sha256: string;
  url: string;
  preview: string;
  frameCount: number;
}

export interface ContentCharacter {
  id: string;
  name: string;
  gender: "male" | "female";
  enabled: boolean;
  defaultActionId?: string;
  shareQuotes?: string[];
  restricted?: boolean;
  accessMode?: "public" | "request" | "invite";
  actions: ContentAction[];
}

export interface ContentCatalog {
  revision: string;
  shareQuotes?: string[];
  characters: ContentCharacter[];
}

export interface Release {
  id: string;
  version: string;
  platform: string;
  title: string;
  notes: string;
  instructions?: string;
  url: string;
  signature: string;
  installerUrl?: string;
  createdAt: string;
  publishedAt?: string;
}

export interface DeveloperInfo {
  name: string;
  email: string;
  wechatQr: string;
  qqQr: string;
}

export interface AdminState {
  shareQuotes?: string[];
  characters: ContentCharacter[];
  catalog: ContentCatalog;
  releases: Release[];
  instructions: string;
  developer: DeveloperInfo;
  holidayGreeting?: HolidayGreetingRemote;
  latest: { version: string; notes: string; title?: string; pub_date: string; platforms: Record<string, { url: string; signature: string; version?: string; title?: string; notes?: string; instructions?: string; pub_date?: string }>; installers?: Record<string, { url: string }> } | null;
}
