export type AuthRole = "admin" | "viewer";

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: AuthRole;
  active: boolean;
  mustChangePassword: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export interface AuthSessionResponse {
  user: AuthUser | null;
  setupRequired: boolean;
}
