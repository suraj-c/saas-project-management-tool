import { Role } from '@prisma/client';

/** Verified per-request identity. Derived server-side from the JWT + DB; never from client params. */
export interface AuthContext {
  userId: string;
  tenantId: string;
  membershipId: string;
  role: Role;
  email: string;
  name: string;
}

export const ROLE_RANK: Record<Role, number> = {
  viewer: 0,
  member: 1,
  manager: 2,
  admin: 3,
};

export function roleAtLeast(role: Role, min: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[min];
}
