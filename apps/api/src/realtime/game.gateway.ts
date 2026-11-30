import {
  WebSocketGateway, WebSocketServer, SubscribeMessage,
  OnGatewayConnection, OnGatewayDisconnect, ConnectedSocket, MessageBody,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { GameStateStore } from './game-state.store';

// Spectating is public, so anonymous connections are allowed — but the origin is
// pinned to the app itself, matching the HTTP layer. `origin: '*'` let any site
// open a socket against this server.
@WebSocketGateway({
  cors: { origin: process.env.APP_URL || 'https://30sec.org', credentials: true },
  namespace: '/',
})
export class GameGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() server: Server;

  private connectedUsers = new Map<string, { userId: string; role: string; nickname: string }>();
  // Game state per tournament for reconnect
  private gameStates = new Map<string, any>();

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly stateStore: GameStateStore,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const token = client.handshake.auth?.token || client.handshake.headers?.authorization?.replace('Bearer ', '');
      if (token) {
        const payload = this.jwt.verify(token, { secret: this.config.get<string>('JWT_ACCESS_SECRET') });
        this.connectedUsers.set(client.id, { userId: payload.sub, role: payload.role, nickname: payload.email });
        client.join('dashboard');
      } else {
        this.connectedUsers.set(client.id, { userId: 'anonymous', role: 'guest', nickname: 'spectator' });
        client.join('dashboard');
      }
    } catch {
      this.connectedUsers.set(client.id, { userId: 'anonymous', role: 'guest', nickname: 'spectator' });
      client.join('dashboard');
    }
  }

  handleDisconnect(client: Socket) { this.connectedUsers.delete(client.id); }

  @SubscribeMessage('join_tournament')
  handleJoinTournament(@ConnectedSocket() client: Socket, @MessageBody() data: { tournamentId: string }) {
    client.join(`tournament:${data.tournamentId}`);
    // Send current game state for reconnect
    const state = this.gameStates.get(data.tournamentId);
    if (state) {
      const now = Date.now();
      let phase = state.phase;
      let timerSeconds = 0;

      if (now < state.readingEndsAt) {
        phase = 'reading';
        timerSeconds = 0;
      } else if (now < state.answeringEndsAt) {
        phase = 'answering';
        timerSeconds = Math.ceil((state.answeringEndsAt - now) / 1000);
      } else {
        phase = 'locked';
      }

      client.emit('game_state_restore', {
        questionId: state.questionId,
        orderIndex: state.orderIndex,
        localizations: state.localizations,
        phase,
        timerSeconds,
      });
    }
    return { event: 'joined_tournament', data: { tournamentId: data.tournamentId } };
  }

  @SubscribeMessage('leave_tournament')
  handleLeaveTournament(@ConnectedSocket() client: Socket, @MessageBody() data: { tournamentId: string }) {
    client.leave(`tournament:${data.tournamentId}`);
    return { event: 'left_tournament', data: { tournamentId: data.tournamentId } };
  }

  @SubscribeMessage('join_admin')
  handleJoinAdmin(@ConnectedSocket() client: Socket, @MessageBody() data: { tournamentId: string }) {
    const user = this.connectedUsers.get(client.id);
    if (user && ['ADMIN', 'SUPERADMIN', 'JUDGE'].includes(user.role)) {
      client.join(`admin:${data.tournamentId}`);
      return { event: 'joined_admin', data: { tournamentId: data.tournamentId } };
    }
    return { event: 'error', data: { message: 'Not authorized' } };
  }

  // ─── Game state management ───────────────────
  //
  // The Map stays the read path so every synchronous getGameState() caller
  // keeps working. Each write is mirrored to Redis so a container restart no
  // longer loses a running question — see GameStateStore.

  setGameState(tournamentId: string, state: any) {
    this.gameStates.set(tournamentId, state);
    this.stateStore.save(tournamentId, state);
  }

  clearGameState(tournamentId: string) {
    this.gameStates.delete(tournamentId);
    this.stateStore.remove(tournamentId);
  }

  setGamePhase(tournamentId: string, phase: string) {
    const s = this.gameStates.get(tournamentId);
    if (s) {
      s.phase = phase;
      this.gameStates.set(tournamentId, s);
      this.stateStore.save(tournamentId, s);
    }
  }

  getGameState(tournamentId: string) { return this.gameStates.get(tournamentId) || null; }

  /** Refill the in-memory Map at boot from what Redis kept. */
  hydrateGameStates(states: Map<string, any>) {
    for (const [tournamentId, state] of states.entries()) {
      this.gameStates.set(tournamentId, state);
    }
  }

  // Emitters
  emitGlobal(event: string, data: any) { this.server.to('dashboard').emit(event, data); }
  emitTournamentStarted(tid: string, data: any) { this.server.to(`tournament:${tid}`).emit('tournament_started', data); }
  emitTournamentFinished(tid: string) { this.server.to(`tournament:${tid}`).emit('tournament_finished', {}); }
  emitQuestionStarted(tid: string, data: any) { this.server.to(`tournament:${tid}`).emit('question_started', data); }
  emitTimerTick(tid: string, sec: number, phase: string) { this.server.to(`tournament:${tid}`).emit('timer_tick', { secondsLeft: sec, phase }); }
  emitPhaseChanged(tid: string, phase: string, sec: number) { this.server.to(`tournament:${tid}`).emit('phase_changed', { phase, seconds: sec }); }
  emitQuestionLocked(tid: string) { this.server.to(`tournament:${tid}`).emit('question_locked', {}); }
  emitJudgementReady(tid: string, data: any) {
    // ⚠ Judgements no longer broadcast to player/spectator room — that would leak
    // the correct answer to other players still thinking. Only admin gets it
    // immediately for the judging UI. Players see results via emitJudgementsRevealed
    // when the question fully ends.
    this.server.to(`admin:${tid}`).emit('judgement_made', data);
  }
  /** Find every live socket belonging to one user (same person, several tabs). */
  private socketIdsForUser(userId: string): string[] {
    const ids: string[] = [];
    for (const [socketId, u] of this.connectedUsers.entries()) {
      if (u.userId === userId) ids.push(socketId);
    }
    return ids;
  }

  /**
   * Tell ONE player privately "we got your answer, wait for reveal" — no result.
   *
   * This used to emit to the whole tournament room with the answer text
   * attached, so anyone in the room — including other players — could read
   * everybody's answers during the answering phase, defeating the synchronized
   * reveal built in RealtimeService. Now it reaches only that player's sockets.
   * Spectator avatar colouring uses emitAnswerStatus below, which carries no text.
   */
  emitYourAnswerReceived(tid: string, userId: string, data: { answerText: string }) {
    for (const socketId of this.socketIdsForUser(userId)) {
      this.server.to(socketId).emit('your_answer_received', { userId, ...data });
    }
  }
  /** Tell room someone (anonymously) submitted an answer — used for spectator avatar coloring. */
  emitAnswerStatus(tid: string, userId: string) {
    this.server.to(`tournament:${tid}`).emit('answer_status', { userId, answered: true });
  }
  /** Reveal all judgements to the room at once — synchronized fairness. */
  emitJudgementsRevealed(tid: string, data: { judgements: any[]; correctAnswer: string }) {
    this.server.to(`tournament:${tid}`).emit('judgements_revealed', data);
  }
  emitAnswerSubmitted(tid: string, data: any) { this.server.to(`admin:${tid}`).emit('answer_submitted', data); }
  emitAllAnswersSubmitted(tid: string) { this.server.to(`admin:${tid}`).emit('all_answers_submitted', {}); }
  emitMatchFinished(tid: string, data: any) { this.server.to(`tournament:${tid}`).emit('match_finished', data); }
  emitReactionUpdated(tid: string, qid: string, reactions: any[]) { this.server.to(`tournament:${tid}`).emit('reactions_updated', { questionId: qid, reactions }); }

  /**
   * Everybody watching this match, grouped by who they are.
   *
   * One entry per distinct viewer, carrying all of that viewer's sockets —
   * the same person with the match open in two tabs is one audience, not two.
   * The admin room is folded in because the host's screen is in both, and
   * building their view twice would send it to them twice.
   *
   * This is what makes a server-side view model possible at all: what a
   * spectator may see and what a player may see are different, so the room
   * cannot be sent one message. It can be sent one message per viewer, built
   * from one load.
   */
  liveAudiences(tournamentId: string): Array<{ key: string; role: string; userId: string; socketIds: string[] }> {
    const rooms = this.rooms();
    const watching = new Set<string>([
      ...(rooms?.get(`tournament:${tournamentId}`) ?? []),
      ...(rooms?.get(`admin:${tournamentId}`) ?? []),
    ]);

    const byViewer = new Map<string, { key: string; role: string; userId: string; socketIds: string[] }>();
    for (const socketId of watching) {
      const user = this.connectedUsers.get(socketId) ?? { userId: 'anonymous', role: 'guest', nickname: '' };
      const key = `${user.role}|${user.userId}`;
      const entry = byViewer.get(key) ?? { key, role: user.role, userId: user.userId, socketIds: [] };
      entry.socketIds.push(socketId);
      byViewer.set(key, entry);
    }
    return [...byViewer.values()];
  }

  /** The whole picture of the match, to one viewer's sockets. */
  emitLiveView(socketIds: string[], view: unknown) {
    for (const socketId of socketIds) {
      this.server.to(socketId).emit('live_view', view);
    }
  }

  /**
   * Who is in which room, from socket.io's own bookkeeping.
   *
   * This needs its own method because the thing `@WebSocketServer()` hands a
   * gateway with a `namespace` option is a Namespace, not a Server — and the
   * two carry the adapter in different places. On a Namespace it is
   * `.adapter`; on a Server it is `.sockets.adapter`, because `.sockets` is
   * that server's default namespace. A Namespace also HAS a `.sockets`, and
   * it is a Map of sockets with no adapter on it at all, so reading
   * `server.sockets.adapter.rooms` returns undefined rather than failing.
   *
   * Which is how `getOnlineCount(tournamentId)` came to answer 0 for every
   * tournament since it was written: silently, with no error anywhere, and
   * the number simply read zero on the host's screen. It is also what made
   * the first end-to-end run of the view model push nothing to anybody, and
   * what a unit test did not catch, because the test faked the Server shape
   * while the application has the Namespace one. Both shapes are now handled
   * here and both are covered by live-audiences.spec.
   */
  private rooms(): Map<string, Set<string>> | undefined {
    const server = this.server as any;
    return server?.adapter?.rooms ?? server?.sockets?.adapter?.rooms;
  }

  getOnlineCount(tid?: string): number {
    if (tid) return this.rooms()?.get(`tournament:${tid}`)?.size || 0;
    return this.connectedUsers.size;
  }
}
