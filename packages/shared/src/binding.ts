export type BindingStatus = "active" | "ended";
export type InvitationStatus =
  | "pending"
  | "accepted"
  | "rejected"
  | "expired"
  | "cancelled";

export interface PublicBinding {
  id: string;
  userAId: string;
  userBId: string;
  partnerUserId: string;
  status: BindingStatus;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

export interface InvitationCreated {
  id: string;
  code: string;
  expiresAt: string;
}
