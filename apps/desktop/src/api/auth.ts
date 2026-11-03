import type { AuthResult, AuthTokens, PublicUser } from "@twogether/shared";
import { apiRequest } from "./client";

export function register(input: {
  username: string;
  password: string;
  nickname: string;
}) {
  return apiRequest<AuthResult>("/auth/register", {
    method: "POST",
    body: input,
  });
}

export function login(input: { username: string; password: string }) {
  return apiRequest<AuthResult>("/auth/login", {
    method: "POST",
    body: input,
  });
}

export function refresh(refreshToken: string) {
  return apiRequest<AuthTokens>("/auth/refresh", {
    method: "POST",
    body: { refreshToken },
  });
}

export function getMe(token: string) {
  return apiRequest<PublicUser>("/users/me", { token });
}

export function logout(token: string) {
  return apiRequest<{ ok: true }>("/auth/logout", {
    method: "POST",
    token,
  });
}
