import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { probeRedis } from './redis-probe';
import { readBackupStatus } from './backup-status';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Where the host-side script leaves one small JSON file saying how the last
 * backup went. Only that file is mounted into this container — never the
 * dumps themselves. See scripts/write-backup-status.sh.
 */
const DEFAULT_BACKUP_STATUS_FILE = '/backup-status/30sec.json';

@Injectable()
export class HealthService implements OnModuleDestroy {
  private readonly logger = new Logger(HealthService.name);
  private readonly startedAt = Date.now();
  private readonly redis: Redis;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.redis = new Redis(this.config.get<string>('REDIS_URL')!, {
      // A health probe must fail fast rather than queue: with the offline
      // queue on, a PING issued while the socket is down waits for a
      // reconnection instead of answering the question being asked.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      lazyConnect: false,
    });
    // ioredis emits 'error' on an EventEmitter; with no listener Node turns
    // that into an uncaught exception, so a Redis outage would stop being a
    // red lamp and start being a dead API.
    this.redis.on('error', (err) => {
      this.logger.debug(`Redis probe connection: ${err.message}`);
    });
  }

  onModuleDestroy() {
    this.redis.disconnect();
  }

  async getSystemHealth() {
    const checks = await Promise.allSettled([
      this.checkDatabase(),
      this.checkRedis(),
      this.getCounts(),
      this.getDiskUsage(),
      this.getBackupStatus(),
    ]);

    const [db, redis, counts, disk, backup] = checks.map(c =>
      c.status === 'fulfilled' ? c.value : { ok: false, error: (c.reason as any)?.message || 'Unknown error' }
    );

    const apiUptime = Math.floor((Date.now() - this.startedAt) / 1000);
    const memoryUsage = process.memoryUsage();

    return {
      timestamp: new Date().toISOString(),
      api: {
        ok: true,
        uptimeSeconds: apiUptime,
        memoryMB: {
          rss: Math.round(memoryUsage.rss / 1024 / 1024),
          heapUsed: Math.round(memoryUsage.heapUsed / 1024 / 1024),
          heapTotal: Math.round(memoryUsage.heapTotal / 1024 / 1024),
        },
        nodeVersion: process.version,
      },
      database: db,
      redis,
      counts,
      disk,
      backup,
    };
  }

  private async checkDatabase() {
    const t0 = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const latency = Date.now() - t0;
      return { ok: true, latencyMs: latency };
    } catch (err: any) {
      return { ok: false, error: err.message };
    }
  }

  private async checkRedis() {
    const configured = !!this.config.get<string>('REDIS_URL');
    if (!configured) {
      return { ok: false, configured: false, note: 'адрес Redis не задан' };
    }
    const probe = await probeRedis(() => this.redis.ping());
    return { configured: true, ...probe };
  }

  private async getCounts() {
    try {
      const [users, profiles, tournaments, questions, answers, feedback, sessions] = await Promise.all([
        this.prisma.user.count(),
        this.prisma.profile.count(),
        this.prisma.tournament.count(),
        this.prisma.question.count(),
        this.prisma.answer.count(),
        this.prisma.feedback.count().catch(() => 0),
        this.prisma.userSession.count().catch(() => 0),
      ]);
      const newFeedback = await this.prisma.feedback.count({ where: { status: 'new' } }).catch(() => 0);
      const activeQuestions = await this.prisma.question.count({ where: { status: 'ACTIVE' } });
      return {
        ok: true,
        users, profiles, tournaments, questions, activeQuestions, answers, feedback, newFeedback, sessions,
      };
    } catch (err: any) {
      return { ok: false, error: err.message };
    }
  }

  private async getDiskUsage() {
    try {
      // /home/node is in container; /tmp is universal; we want to give a rough idea
      const stats = fs.statfsSync('/');
      const totalGB = (stats.blocks * stats.bsize) / 1024 / 1024 / 1024;
      const freeGB = (stats.bavail * stats.bsize) / 1024 / 1024 / 1024;
      const usedGB = totalGB - freeGB;
      const usagePct = Math.round((usedGB / totalGB) * 100);
      return {
        ok: true,
        totalGB: Math.round(totalGB * 10) / 10,
        usedGB: Math.round(usedGB * 10) / 10,
        freeGB: Math.round(freeGB * 10) / 10,
        usagePct,
      };
    } catch (err: any) {
      return { ok: false, error: err.message };
    }
  }

  private async getBackupStatus() {
    const file =
      this.config.get<string>('BACKUP_STATUS_FILE') || DEFAULT_BACKUP_STATUS_FILE;
    let raw: string | null = null;
    try {
      raw = await fs.promises.readFile(file, 'utf8');
    } catch (err: any) {
      // A missing file is the ordinary case before the host script is
      // installed, and readBackupStatus turns it into "не знаю" rather than
      // into a green light. Anything else is worth a line in the log.
      if (err?.code !== 'ENOENT') {
        this.logger.warn(`Could not read backup status at ${file}: ${err.message}`);
      }
    }
    return { ...readBackupStatus(raw, Date.now()), source: file };
  }
}
