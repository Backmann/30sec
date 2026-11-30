import { GameGateway } from './game.gateway';

/**
 * Who is watching a match, and how they are grouped.
 *
 * This is the one piece of the view model that reads socket.io's own
 * bookkeeping, and it is the piece that cannot be seen in review: if it comes
 * back empty, nothing is pushed anywhere and every screen silently falls back
 * to whatever it last knew. So it is asked directly, against the shape the
 * adapter actually holds — a Map of room name to a Set of socket ids.
 */
describe('GameGateway.liveAudiences', () => {
  function gateway(rooms: Record<string, string[]>, users: Record<string, { userId: string; role: string }>) {
    const g = new GameGateway({} as any, {} as any, {} as any);
    (g as any).server = {
      sockets: {
        adapter: {
          rooms: new Map(Object.entries(rooms).map(([room, ids]) => [room, new Set(ids)])),
        },
      },
    };
    (g as any).connectedUsers = new Map(
      Object.entries(users).map(([socketId, u]) => [socketId, { ...u, nickname: u.userId }]),
    );
    return g;
  }

  it('finds everyone in the tournament room', () => {
    const g = gateway(
      { 'tournament:t1': ['s1', 's2'] },
      { s1: { userId: 'u1', role: 'USER' }, s2: { userId: 'u2', role: 'USER' } },
    );

    const audiences = g.liveAudiences('t1');
    expect(audiences).toHaveLength(2);
    expect(audiences.map((a) => a.userId).sort()).toEqual(['u1', 'u2']);
  });

  it('counts one person with two tabs as one audience', () => {
    // Their view is built once and sent to both sockets, rather than built
    // twice.
    const g = gateway(
      { 'tournament:t1': ['s1', 's2'] },
      { s1: { userId: 'u1', role: 'USER' }, s2: { userId: 'u1', role: 'USER' } },
    );

    const audiences = g.liveAudiences('t1');
    expect(audiences).toHaveLength(1);
    expect(audiences[0].socketIds.sort()).toEqual(['s1', 's2']);
  });

  it('folds the admin room in without sending the host two views', () => {
    // The host's screen is in both rooms, which is exactly how it would get
    // its view twice.
    const g = gateway(
      { 'tournament:t1': ['s1', 'host1'], 'admin:t1': ['host1'] },
      { s1: { userId: 'u1', role: 'USER' }, host1: { userId: 'admin', role: 'ADMIN' } },
    );

    const audiences = g.liveAudiences('t1');
    expect(audiences).toHaveLength(2);
    const hostAudience = audiences.find((a) => a.role === 'ADMIN')!;
    expect(hostAudience.socketIds).toEqual(['host1']);
  });

  it('treats a socket it does not know as an anonymous spectator', () => {
    const g = gateway({ 'tournament:t1': ['s9'] }, {});
    expect(g.liveAudiences('t1')).toEqual([
      { key: 'guest|anonymous', role: 'guest', userId: 'anonymous', socketIds: ['s9'] },
    ]);
  });

  it('groups every anonymous spectator together', () => {
    // They all see the same thing, so they are one shaping and many sockets.
    const g = gateway(
      { 'tournament:t1': ['s1', 's2', 's3'] },
      {
        s1: { userId: 'anonymous', role: 'guest' },
        s2: { userId: 'anonymous', role: 'guest' },
        s3: { userId: 'anonymous', role: 'guest' },
      },
    );
    const audiences = g.liveAudiences('t1');
    expect(audiences).toHaveLength(1);
    expect(audiences[0].socketIds).toHaveLength(3);
  });

  it('is empty when nobody is watching, which is what stops the query', () => {
    expect(gateway({}, {}).liveAudiences('t1')).toEqual([]);
    expect(gateway({ 'tournament:other': ['s1'] }, {}).liveAudiences('t1')).toEqual([]);
  });

  it('is empty rather than broken before the socket server exists', () => {
    const g = new GameGateway({} as any, {} as any, {} as any);
    expect(g.liveAudiences('t1')).toEqual([]);
  });
});
