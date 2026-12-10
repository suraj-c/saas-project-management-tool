import { Role } from '@prisma/client';
import { AuthContext, roleAtLeast } from '../auth-context';

export type Action =
  | 'members.manage'
  | 'members.read'
  | 'project.create'
  | 'project.read'
  | 'project.update'
  | 'project.delete'
  | 'board.manage'
  | 'task.create'
  | 'task.read'
  | 'task.update'
  | 'task.delete'
  | 'comment.create'
  | 'time.create'
  | 'time.update'
  | 'time.manage'
  | 'reports.view'
  | 'reports.personal'
  | 'reports.export'
  | 'audit.read'
  | 'tenant.export';

/** Static role → action matrix (first layer). */
const MATRIX: Record<Role, ReadonlySet<Action>> = {
  admin: new Set<Action>([
    'members.manage', 'members.read', 'project.create', 'project.read', 'project.update', 'project.delete',
    'board.manage', 'task.create', 'task.read', 'task.update', 'task.delete', 'comment.create',
    'time.create', 'time.update', 'time.manage', 'reports.view', 'reports.personal', 'reports.export',
    'audit.read', 'tenant.export',
  ]),
  manager: new Set<Action>([
    'members.read', 'project.create', 'project.read', 'project.update', 'project.delete', 'board.manage',
    'task.create', 'task.read', 'task.update', 'task.delete', 'comment.create', 'time.create',
    'time.update', 'time.manage', 'reports.view', 'reports.personal', 'reports.export',
  ]),
  member: new Set<Action>([
    'members.read', 'project.read', 'task.create', 'task.read', 'task.update', 'task.delete',
    'comment.create', 'time.create', 'time.update', 'reports.personal',
  ]),
  viewer: new Set<Action>(['members.read', 'project.read', 'task.read']),
};

export function can(role: Role, action: Action): boolean {
  return MATRIX[role].has(action);
}

export interface ProjectLike {
  ownerMembershipId: string;
}
export interface TaskLike {
  assigneeMembershipId: string | null;
  reporterMembershipId: string;
  project: ProjectLike;
}
export interface TimeEntryLike {
  userMembershipId: string;
  task: { project: ProjectLike };
}

/**
 * Resource-scoped checks (second layer, evaluated in services against current DB state).
 * - Admins can do anything inside their tenant.
 * - Managers administer projects they own.
 * - Members act on their own tasks (assignee or reporter) and their own time entries.
 */
export const permission = {
  check(ctx: AuthContext, action: Action): boolean {
    return can(ctx.role, action);
  },

  manageProject(ctx: AuthContext, project: ProjectLike): boolean {
    if (ctx.role === 'admin') return true;
    return ctx.role === 'manager' && project.ownerMembershipId === ctx.membershipId;
  },

  updateTask(ctx: AuthContext, task: TaskLike): boolean {
    if (!can(ctx.role, 'task.update')) return false;
    if (roleAtLeast(ctx.role, 'manager')) return true;
    return task.assigneeMembershipId === ctx.membershipId || task.reporterMembershipId === ctx.membershipId;
  },

  deleteTask(ctx: AuthContext, task: TaskLike): boolean {
    if (!can(ctx.role, 'task.delete')) return false;
    if (roleAtLeast(ctx.role, 'manager')) return true;
    return task.reporterMembershipId === ctx.membershipId;
  },

  manageTimeEntry(ctx: AuthContext, entry: TimeEntryLike): boolean {
    if (ctx.role === 'admin') return true;
    if (ctx.role === 'manager') {
      return entry.userMembershipId === ctx.membershipId || entry.task.project.ownerMembershipId === ctx.membershipId;
    }
    if (ctx.role === 'member') return entry.userMembershipId === ctx.membershipId;
    return false;
  },

  /** Managers may see a project's entries when they own the project; members only their own. */
  viewProjectTimeEntries(ctx: AuthContext, project: ProjectLike): boolean {
    return permission.manageProject(ctx, project);
  },
};
