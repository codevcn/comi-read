import * as crypto from 'crypto';
import type { IncomingMessage, Server } from 'http';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  Controller,
  Post,
  Get,
  HttpCode,
  Query,
  Req,
  Res,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectRepository } from '@nestjs/typeorm';
import type { Request, Response } from 'express';
import { Repository } from 'typeorm';
import { WebSocket, WebSocketServer } from 'ws';
import { APP_CONFIG, AppConfig } from '../../config/app-config';
import { MessageFactory, PolicyConstants } from '../../common/constants';
import { AppUser } from '../database/entities';
import { RoleHierarchyService } from '../../modules/auth/role-hierarchy.service';

const RECORD_SEPARATOR = '\x1e';
const PING_INTERVAL_MS = 15_000;

export interface SignalRMessageDto {
  name: string;
  priority?: number;
  code?: string;
  title?: string;
  subTitle?: string;
  eventType?: string;
  progress?: number;
  correlationId?: string;
  body?: unknown;
}

interface HubClient {
  connectionId: string;
  userId: number;
  username: string;
  isAdmin: boolean;
  transport: 'ws' | 'sse';
  ws?: WebSocket;
  sseRes?: Response;
  handshakeCompleted: boolean;
  closed: boolean;
}

export interface AccessChecker {
  hasAccessToLibrary(userId: number, libraryId: number): Promise<boolean>;
  hasAccessToSeries(userId: number, seriesId: number): Promise<boolean>;
}

/**
 * Option A: Strict ASP.NET Core SignalR JSON Protocol v1 gateway.
 * Supports @microsoft/signalr clients unchanged via:
 *   - POST /hubs/messages/negotiate?negotiateVersion=1
 *   - WebSocket /hubs/messages?id=<token>&access_token=<jwt>
 *   - SSE GET /hubs/messages?id=<token> + POST /hubs/messages?id=<token>
 */
@Injectable()
export class SignalRService implements OnModuleDestroy {
  private readonly logger = new Logger(SignalRService.name);
  private readonly clients = new Map<string, HubClient>();
  private readonly pendingTokens = new Map<string, { userId: number; username: string; isAdmin: boolean; expiresAt: number }>();
  private wss?: WebSocketServer;
  private pingTimer?: NodeJS.Timeout;
  private accessChecker?: AccessChecker;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly jwtService: JwtService,
    @InjectRepository(AppUser) private readonly userRepo: Repository<AppUser>,
    private readonly roleHierarchy: RoleHierarchyService,
  ) {}

  setAccessChecker(checker: AccessChecker): void {
    this.accessChecker = checker;
  }

  attachToServer(server: Server): void {
    if (this.wss) return;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });

    server.on('upgrade', (req: IncomingMessage, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });

    this.pingTimer = setInterval(() => this.sendPings(), PING_INTERVAL_MS);
    this.pingTimer.unref();
    this.logger.log('SignalR JSON v1 gateway attached at /hubs/messages');
  }

  onModuleDestroy(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    for (const client of this.clients.values()) {
      this.closeClient(client);
    }
    this.clients.clear();
    this.wss?.close();
  }

  async authenticateToken(token: string | undefined): Promise<{ userId: number; username: string; isAdmin: boolean } | null> {
    if (!token) return null;
    try {
      const payload = await this.jwtService.verifyAsync<Record<string, any>>(token, {
        secret: this.config.jwtSecret,
      });
      const userId = Number(payload.nameid ?? payload.sub);
      if (!Number.isInteger(userId) || userId <= 0) return null;

      const user = await this.userRepo.findOne({
        where: { id: userId },
        relations: { userRoles: { role: true } },
      });
      if (!user) return null;
      const directRoles = (user.userRoles ?? []).map((ur) => ur.role?.name).filter(Boolean) as string[];
      const effectiveRoles = await this.roleHierarchy.expandRoles(directRoles);
      const isAdmin = effectiveRoles.includes(PolicyConstants.AdminRole);
      if (!isAdmin && !effectiveRoles.includes(PolicyConstants.LoginRole)) return null;

      return { userId: user.id, username: user.userName, isAdmin };
    } catch {
      return null;
    }
  }

  createNegotiateResponse(
    auth: { userId: number; username: string; isAdmin: boolean },
    negotiateVersion?: string,
  ): Record<string, unknown> {
    // Cleanup expired pending tokens
    const now = Date.now();
    for (const [k, v] of this.pendingTokens.entries()) {
      if (v.expiresAt < now) this.pendingTokens.delete(k);
    }

    const connectionId = crypto.randomBytes(16).toString('base64url');
    const connectionToken = crypto.randomBytes(24).toString('base64url');
    this.pendingTokens.set(connectionToken, {
      ...auth,
      expiresAt: now + 60_000,
    });

    const ver = Number(negotiateVersion ?? 0);
    return {
      negotiateVersion: ver >= 1 ? 1 : 0,
      connectionId,
      ...(ver >= 1 ? { connectionToken } : {}),
      // Omit useStatefulReconnect so client uses clean reconnect + state resync
      availableTransports: [
        { transport: 'WebSockets', transferFormats: ['Text'] },
        { transport: 'ServerSentEvents', transferFormats: ['Text'] },
      ],
    };
  }

  private extractTokenFromRequest(req: IncomingMessage | Request, url: URL): string | undefined {
    const queryToken = url.searchParams.get('access_token');
    if (queryToken) return queryToken;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return undefined;
  }

  private async handleUpgrade(req: IncomingMessage, socket: any, head: Buffer): Promise<void> {
    const base = this.config.baseUrl === '/' ? '' : this.config.baseUrl.slice(0, -1);
    const reqUrl = new URL(req.url ?? '/', 'http://localhost');
    const expectedPath = `${base}/hubs/messages`;
    if (reqUrl.pathname !== expectedPath && reqUrl.pathname !== '/hubs/messages') {
      return; // Let other upgrade handlers handle it if any
    }

    const connToken = reqUrl.searchParams.get('id');
    let auth: { userId: number; username: string; isAdmin: boolean } | null = null;
    if (connToken && this.pendingTokens.has(connToken)) {
      const pending = this.pendingTokens.get(connToken)!;
      if (pending.expiresAt >= Date.now()) {
        auth = { userId: pending.userId, username: pending.username, isAdmin: pending.isAdmin };
        this.pendingTokens.delete(connToken);
      }
    }
    if (!auth) {
      auth = await this.authenticateToken(this.extractTokenFromRequest(req, reqUrl));
    }

    if (!auth || !this.wss) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const connectionId = connToken ?? crypto.randomBytes(16).toString('base64url');
      const client: HubClient = {
        connectionId,
        userId: auth!.userId,
        username: auth!.username,
        isAdmin: auth!.isAdmin,
        transport: 'ws',
        ws,
        handshakeCompleted: false,
        closed: false,
      };
      this.clients.set(connectionId, client);

      ws.on('message', (data) => {
        const text = typeof data === 'string' ? data : data.toString('utf8');
        this.handleIncomingFrames(client, text);
      });

      ws.on('close', () => this.onClientDisconnected(client));
      ws.on('error', () => this.onClientDisconnected(client));
    });
  }

  attachSseClient(
    connectionId: string,
    auth: { userId: number; username: string; isAdmin: boolean },
    res: Response,
  ): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(':\r\n\r\n');

    const client: HubClient = {
      connectionId,
      ...auth,
      transport: 'sse',
      sseRes: res,
      handshakeCompleted: false,
      closed: false,
    };
    this.clients.set(connectionId, client);

    res.on('close', () => this.onClientDisconnected(client));
  }

  handlePostFrames(connectionId: string, userId: number, rawBody: string): boolean {
    const client = this.clients.get(connectionId);
    if (!client || client.userId !== userId || client.closed) return false;
    this.handleIncomingFrames(client, rawBody);
    return true;
  }

  consumePendingToken(token: string | undefined): { userId: number; username: string; isAdmin: boolean } | null {
    if (!token) return null;
    const pending = this.pendingTokens.get(token);
    if (!pending || pending.expiresAt < Date.now()) {
      this.pendingTokens.delete(token);
      return null;
    }
    this.pendingTokens.delete(token);
    return { userId: pending.userId, username: pending.username, isAdmin: pending.isAdmin };
  }

  private handleIncomingFrames(client: HubClient, raw: string): void {
    const frames = raw.split(RECORD_SEPARATOR).filter((f) => f.trim().length > 0);
    for (const frame of frames) {
      let parsed: any;
      try {
        parsed = JSON.parse(frame);
      } catch {
        this.sendRaw(client, JSON.stringify({ error: 'Invalid JSON frame' }));
        this.closeClient(client);
        return;
      }

      if (!client.handshakeCompleted) {
        if (parsed.protocol !== 'json' || parsed.version !== 1) {
          this.sendRaw(client, JSON.stringify({ error: `Unsupported protocol: ${parsed.protocol}` }));
          this.closeClient(client);
          return;
        }
        client.handshakeCompleted = true;
        this.sendRaw(client, '{}');
        this.broadcastOnlineUsers();
        continue;
      }

      // Type 6 = Ping, Type 7 = Close
      if (parsed.type === 6) {
        this.sendRaw(client, JSON.stringify({ type: 6 }));
      } else if (parsed.type === 7) {
        this.closeClient(client);
        return;
      }
    }
  }

  private onClientDisconnected(client: HubClient): void {
    if (client.closed) return;
    client.closed = true;
    this.clients.delete(client.connectionId);
    if (client.handshakeCompleted) {
      this.broadcastOnlineUsers();
    }
  }

  private closeClient(client: HubClient): void {
    if (client.closed) return;
    client.closed = true;
    this.clients.delete(client.connectionId);
    try {
      client.ws?.close();
    } catch {
      // ignore
    }
    try {
      client.sseRes?.end();
    } catch {
      // ignore
    }
  }

  private sendRaw(client: HubClient, json: string): void {
    if (client.closed) return;
    try {
      if (client.transport === 'ws' && client.ws && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(json + RECORD_SEPARATOR);
      } else if (client.transport === 'sse' && client.sseRes && !client.sseRes.writableEnded) {
        client.sseRes.write(`data: ${json}${RECORD_SEPARATOR}\n\n`);
      }
    } catch {
      this.onClientDisconnected(client);
    }
  }

  private sendInvocation(client: HubClient, target: string, args: unknown[]): void {
    if (!client.handshakeCompleted || client.closed) return;
    this.sendRaw(client, JSON.stringify({ type: 1, target, arguments: args }));
  }

  private sendPings(): void {
    for (const client of this.clients.values()) {
      if (client.handshakeCompleted) {
        this.sendRaw(client, JSON.stringify({ type: 6 }));
      }
    }
  }

  getOnlineUsernames(): string[] {
    const set = new Set<string>();
    for (const c of this.clients.values()) {
      if (c.handshakeCompleted) set.add(c.username);
    }
    return [...set];
  }

  getOnlineUserIds(): number[] {
    const set = new Set<number>();
    for (const c of this.clients.values()) {
      if (c.handshakeCompleted) set.add(c.userId);
    }
    return [...set];
  }

  private broadcastOnlineUsers(): void {
    const online = this.getOnlineUsernames();
    for (const client of this.clients.values()) {
      this.sendInvocation(client, MessageFactory.OnlineUsers, [online]);
    }
  }

  async sendMessage(method: string, message: SignalRMessageDto, onlyAdmins = true): Promise<void> {
    const targets = await this.resolveRecipients(message, onlyAdmins);
    for (const client of targets) {
      this.sendInvocation(client, method, [message]);
    }
  }

  sendMessageToUser(method: string, message: SignalRMessageDto, userId: number): void {
    for (const client of this.clients.values()) {
      if (client.userId === userId) {
        this.sendInvocation(client, method, [message]);
      }
    }
  }

  private async resolveRecipients(message: SignalRMessageDto, onlyAdmins: boolean): Promise<HubClient[]> {
    const active = [...this.clients.values()].filter((c) => c.handshakeCompleted && !c.closed);
    if (onlyAdmins) {
      return active.filter((c) => c.isAdmin);
    }

    if (message.name === MessageFactory.LibraryModified) {
      return active;
    }

    const body = (message.body ?? {}) as Record<string, unknown>;
    const libraryId = typeof body.libraryId === 'number' ? body.libraryId : typeof body.LibraryId === 'number' ? body.LibraryId : null;
    const seriesId = typeof body.seriesId === 'number' ? body.seriesId : typeof body.SeriesId === 'number' ? body.SeriesId : null;

    if (libraryId == null && seriesId == null) {
      return active;
    }

    if (!this.accessChecker) {
      return active.filter((c) => c.isAdmin);
    }

    const allowed: HubClient[] = [];
    const decisionCache = new Map<number, boolean>();

    for (const client of active) {
      if (client.isAdmin) {
        allowed.push(client);
        continue;
      }
      if (!decisionCache.has(client.userId)) {
        let canSee = false;
        if (seriesId != null && message.name !== MessageFactory.SeriesRemoved) {
          canSee = await this.accessChecker.hasAccessToSeries(client.userId, seriesId);
        } else if (libraryId != null) {
          canSee = await this.accessChecker.hasAccessToLibrary(client.userId, libraryId);
        }
        decisionCache.set(client.userId, canSee);
      }
      if (decisionCache.get(client.userId)) {
        allowed.push(client);
      }
    }
    return allowed;
  }
}

@Controller('hubs/messages')
export class SignalRController {
  constructor(private readonly signalR: SignalRService) {}

  private extractBearer(req: Request, queryToken?: string): string | undefined {
    if (queryToken) return queryToken;
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return undefined;
  }

  @Post('negotiate')
  @HttpCode(200)
  async negotiate(
    @Req() req: Request,
    @Query('negotiateVersion') negotiateVersion?: string,
    @Query('access_token') accessToken?: string,
  ) {
    const auth = await this.signalR.authenticateToken(this.extractBearer(req, accessToken));
    if (!auth) {
      throw new UnauthorizedException('Invalid hub credentials');
    }
    return this.signalR.createNegotiateResponse(auth, negotiateVersion);
  }

  @Get()
  async sseStream(
    @Req() req: Request,
    @Res() res: Response,
    @Query('id') id?: string,
    @Query('access_token') accessToken?: string,
  ) {
    let auth = this.signalR.consumePendingToken(id);
    if (!auth) {
      auth = await this.signalR.authenticateToken(this.extractBearer(req, accessToken));
    }
    if (!auth) {
      res.status(401).end();
      return;
    }
    const connectionId = id || crypto.randomBytes(16).toString('base64url');
    this.signalR.attachSseClient(connectionId, auth, res);
  }

  @Post()
  async ssePost(
    @Req() req: Request,
    @Res() res: Response,
    @Query('id') id?: string,
    @Query('access_token') accessToken?: string,
  ) {
    const auth = await this.signalR.authenticateToken(this.extractBearer(req, accessToken));
    if (!auth || !id) {
      res.status(401).end();
      return;
    }
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
    const ok = this.signalR.handlePostFrames(id, auth.userId, raw);
    res.status(ok ? 200 : 404).end();
  }
}
