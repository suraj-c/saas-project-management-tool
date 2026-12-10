import { Inject, Logger, Module, OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { ENV, Env } from '../config/env';
import { TenantAwarePrismaService } from '../common/prisma/tenant-aware-prisma.service';
import { AccessTokenPayload } from '../auth/jwt.module';
import { RealtimeService, RealtimeServiceModule, rooms } from './realtime.service';
import { AuthModule } from '../auth/auth.module';

interface SocketAuth {
  userId: string;
  tenantId: string;
  membershipId: string;
}

const joinSchema = z.object({ projectId: z.string().uuid() });

/**
 * `/realtime` namespace. Clients authenticate with `auth: { token }` on connect.
 * Each socket auto-joins its member room; it may join project rooms belonging to
 * its tenant only (verified against the DB with RLS).
 */
@WebSocketGateway({ namespace: '/realtime', cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit {
  private readonly logger = new Logger(RealtimeGateway.name);
  @WebSocketServer() server!: Server;

  constructor(
    private readonly jwt: JwtService,
    private readonly db: TenantAwarePrismaService,
    private readonly realtime: RealtimeService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.realtime.onMessage((msg) => {
      this.server.to(msg.room).emit(msg.event, { ...(msg.payload as object), at: msg.at });
    });
  }

  async handleConnection(socket: Socket): Promise<void> {
    try {
      const token = (socket.handshake.auth?.token as string | undefined) ?? '';
      const payload = this.jwt.verify<AccessTokenPayload>(token, { secret: this.env.JWT_SECRET });
      if (payload.type !== 'access') throw new Error('wrong token type');
      const membership = await this.db
        .forTenant(payload.tid)
        .membership.findFirst({ where: { id: payload.mid, status: 'active' }, select: { id: true } });
      if (!membership) throw new Error('membership inactive');
      const auth: SocketAuth = { userId: payload.sub, tenantId: payload.tid, membershipId: payload.mid };
      socket.data.auth = auth;
      await socket.join(rooms.member(auth.tenantId, auth.membershipId));
      socket.emit('connected', { membershipId: auth.membershipId });
    } catch (err) {
      this.logger.debug(`Rejected socket: ${(err as Error).message}`);
      socket.emit('error', { message: 'unauthorized' });
      socket.disconnect(true);
    }
  }

  handleDisconnect(_socket: Socket): void {
    /* rooms are cleaned up by socket.io */
  }

  @SubscribeMessage('project:join')
  async joinProject(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const auth = socket.data.auth as SocketAuth | undefined;
    const parsed = joinSchema.safeParse(body);
    if (!auth || !parsed.success) return { ok: false, error: 'bad_request' };
    const project = await this.db
      .forTenant(auth.tenantId)
      .project.findFirst({ where: { id: parsed.data.projectId, deletedAt: null }, select: { id: true } });
    if (!project) return { ok: false, error: 'not_found' };
    await socket.join(rooms.project(auth.tenantId, project.id));
    return { ok: true, room: rooms.project(auth.tenantId, project.id) };
  }

  @SubscribeMessage('project:leave')
  async leaveProject(@ConnectedSocket() socket: Socket, @MessageBody() body: unknown) {
    const auth = socket.data.auth as SocketAuth | undefined;
    const parsed = joinSchema.safeParse(body);
    if (!auth || !parsed.success) return { ok: false };
    await socket.leave(rooms.project(auth.tenantId, parsed.data.projectId));
    return { ok: true };
  }
}

@Module({
  imports: [RealtimeServiceModule, AuthModule],
  providers: [RealtimeGateway],
  exports: [RealtimeServiceModule],
})
export class RealtimeModule {}
