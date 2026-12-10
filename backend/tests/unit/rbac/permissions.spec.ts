import { Role } from '@prisma/client';
import { Action, can, permission } from '../../../src/common/rbac/permissions';
import { AuthContext } from '../../../src/common/auth-context';

const ctx = (role: Role, membershipId = 'me'): AuthContext => ({
  userId: 'u',
  tenantId: 't',
  membershipId,
  role,
  email: 'x@example.com',
  name: 'X',
});

const ALL_ACTIONS: Action[] = [
  'members.manage', 'members.read', 'project.create', 'project.read', 'project.update', 'project.delete',
  'board.manage', 'task.create', 'task.read', 'task.update', 'task.delete', 'comment.create',
  'time.create', 'time.update', 'time.manage', 'reports.view', 'reports.personal', 'reports.export',
  'audit.read', 'tenant.export',
];

describe('permission matrix', () => {
  const expected: Record<Role, Action[]> = {
    admin: ALL_ACTIONS,
    manager: ALL_ACTIONS.filter((a) => !['members.manage', 'audit.read', 'tenant.export'].includes(a)),
    member: ['members.read', 'project.read', 'task.create', 'task.read', 'task.update', 'task.delete', 'comment.create', 'time.create', 'time.update', 'reports.personal'],
    viewer: ['members.read', 'project.read', 'task.read'],
  };

  it.each(Object.keys(expected) as Role[])('%s has exactly the expected actions', (role) => {
    for (const action of ALL_ACTIONS) {
      expect({ role, action, allowed: can(role, action) }).toEqual({ role, action, allowed: expected[role].includes(action) });
    }
  });

  it('viewer can never mutate', () => {
    for (const action of ALL_ACTIONS.filter((a) => !a.endsWith('.read'))) expect(can('viewer', action)).toBe(false);
  });
});

describe('resource-scoped checks', () => {
  const project = { ownerMembershipId: 'owner' };
  const task = { assigneeMembershipId: 'assignee', reporterMembershipId: 'reporter', project };

  it('manageProject: admin always, manager only when owner', () => {
    expect(permission.manageProject(ctx('admin'), project)).toBe(true);
    expect(permission.manageProject(ctx('manager', 'owner'), project)).toBe(true);
    expect(permission.manageProject(ctx('manager', 'other'), project)).toBe(false);
    expect(permission.manageProject(ctx('member', 'owner'), project)).toBe(false);
  });

  it('updateTask: members only on their own tasks', () => {
    expect(permission.updateTask(ctx('member', 'assignee'), task)).toBe(true);
    expect(permission.updateTask(ctx('member', 'reporter'), task)).toBe(true);
    expect(permission.updateTask(ctx('member', 'stranger'), task)).toBe(false);
    expect(permission.updateTask(ctx('manager', 'stranger'), task)).toBe(true);
    expect(permission.updateTask(ctx('viewer', 'assignee'), task)).toBe(false);
  });

  it('deleteTask: creator or manager+', () => {
    expect(permission.deleteTask(ctx('member', 'reporter'), task)).toBe(true);
    expect(permission.deleteTask(ctx('member', 'assignee'), task)).toBe(false);
    expect(permission.deleteTask(ctx('manager', 'x'), task)).toBe(true);
    expect(permission.deleteTask(ctx('admin', 'x'), task)).toBe(true);
    expect(permission.deleteTask(ctx('viewer', 'reporter'), task)).toBe(false);
  });

  it('manageTimeEntry: own entries for members, owned projects for managers, everything for admins', () => {
    const entry = { userMembershipId: 'worker', task: { project } };
    expect(permission.manageTimeEntry(ctx('member', 'worker'), entry)).toBe(true);
    expect(permission.manageTimeEntry(ctx('member', 'other'), entry)).toBe(false);
    expect(permission.manageTimeEntry(ctx('manager', 'owner'), entry)).toBe(true);
    expect(permission.manageTimeEntry(ctx('manager', 'not-owner'), entry)).toBe(false);
    expect(permission.manageTimeEntry(ctx('admin', 'x'), entry)).toBe(true);
    expect(permission.manageTimeEntry(ctx('viewer', 'worker'), entry)).toBe(false);
  });
});
