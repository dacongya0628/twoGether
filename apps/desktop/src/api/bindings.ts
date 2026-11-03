import type { InvitationCreated, PublicBinding } from "@twogether/shared";
import { apiRequest } from "./client";

export function createInvitation(token: string) {
  return apiRequest<InvitationCreated>("/bindings/invitations", {
    method: "POST",
    token,
  });
}

export function acceptInvitation(token: string, code: string) {
  return apiRequest<PublicBinding>("/bindings/accept", {
    method: "POST",
    token,
    body: { code },
  });
}

export function rejectInvitation(token: string, code: string) {
  return apiRequest<{ ok: true }>("/bindings/reject", {
    method: "POST",
    token,
    body: { code },
  });
}

export function getCurrentBinding(token: string) {
  return apiRequest<PublicBinding>("/bindings/current", { token });
}

export function unbind(token: string) {
  return apiRequest<{ ok: true }>("/bindings/current", {
    method: "DELETE",
    token,
  });
}
