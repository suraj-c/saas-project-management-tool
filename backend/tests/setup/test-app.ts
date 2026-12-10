import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createApp } from '../../src/main';
import { PrismaService } from '../../src/common/prisma/prisma.service';
import { resetEnvCache } from '../../src/config/env';

export interface TestSession {
  accessToken: string;
  refreshToken: string;
  tenantId: string;
  membershipId: string;
  userId: string;
  email: string;
}

export class TestApp {
  app!: INestApplication;
  prisma!: PrismaService;

  async start(): Promise<this> {
    resetEnvCache();
    this.app = await createApp();
    await this.app.init();
    this.prisma = this.app.get(PrismaService);
    return this;
  }

  async stop(): Promise<void> {
    await this.app?.close();
  }

  get http() {
    return request(this.app.getHttpServer());
  }

  as(session: TestSession) {
    const h = { Authorization: `Bearer ${session.accessToken}` };
    const server = this.app.getHttpServer();
    return {
      get: (url: string) => request(server).get(url).set(h),
      post: (url: string) => request(server).post(url).set(h),
      patch: (url: string) => request(server).patch(url).set(h),
      delete: (url: string) => request(server).delete(url).set(h),
    };
  }

  /** Creates a fresh tenant with an admin user and returns an authenticated session. */
  async signup(label = 'org'): Promise<TestSession> {
    const email = `${label}-${randomUUID().slice(0, 8)}@example.com`;
    const res = await this.http
      .post('/api/v1/auth/signup')
      .send({ organizationName: `${label} ${randomUUID().slice(0, 4)}`, name: `${label} admin`, email, password: 'correct-horse-battery' })
      .expect(201);
    return {
      accessToken: res.body.tokens.accessToken,
      refreshToken: res.body.tokens.refreshToken,
      tenantId: res.body.tenant.id,
      membershipId: res.body.tenant.membershipId,
      userId: res.body.user.id,
      email,
    };
  }

  /** Invites + accepts a member with the given role in the admin's tenant. */
  async invite(admin: TestSession, role: 'admin' | 'manager' | 'member' | 'viewer', label: string = role): Promise<TestSession> {
    const email = `${label}-${randomUUID().slice(0, 8)}@example.com`;
    const inv = await this.as(admin).post('/api/v1/memberships/invite').send({ email, role }).expect(201);
    const token = new URL(inv.body.acceptUrl).searchParams.get('token')!;
    const acc = await this.http
      .post('/api/v1/memberships/accept')
      .send({ token, name: `${label} user`, password: 'correct-horse-battery' })
      .expect(200);
    return {
      accessToken: acc.body.tokens.accessToken,
      refreshToken: acc.body.tokens.refreshToken,
      tenantId: acc.body.tenant.id,
      membershipId: acc.body.tenant.membershipId,
      userId: acc.body.user.id,
      email,
    };
  }

  async createProject(s: TestSession, name = 'Project') {
    const res = await this.as(s).post('/api/v1/projects').send({ name }).expect(201);
    return res.body as { id: string; boards: { id: string }[] };
  }

  async board(s: TestSession, boardId: string) {
    const res = await this.as(s).get(`/api/v1/boards/${boardId}`).expect(200);
    return res.body as { id: string; columns: { id: string; name: string; isDone: boolean; tasks: { id: string; position: string }[] }[] };
  }

  async createTask(s: TestSession, projectId: string, body: Record<string, unknown> = {}) {
    const res = await this.as(s).post(`/api/v1/projects/${projectId}/tasks`).send({ title: 'Task', ...body }).expect(201);
    return res.body as { id: string; columnId: string; position: string; assigneeMembershipId: string | null };
  }
}
