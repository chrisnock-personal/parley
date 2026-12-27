// src/routes/system.ts
// System Health + Audit log, admin-only. Ported from Walk the Nxt Floor's
// backend/src/routes/system.ts -same shape for the parts that are 100%
// generic Linux/Postgres (host CPU/mem/disk, db stats, audit search), but
// adapted where WTNF assumed a single container: no supervisor log files
// here, so the log viewer talks to the podman API socket instead of tailing
// local files, and there's a genuine pbx-core reachability check WTNF has
// no equivalent of.
import { Router, Request, Response, NextFunction } from 'express';
import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as os from 'os';
import { execSync } from 'child_process';
import { requireAuth, requireRole } from '../middleware/session';
import { query, queryOne } from '../db/pool';
import { getTableSizes } from '../services/tableSizes';
import { getConfigWarnings } from '../services/configWarnings';
import { logReaderStatusError, logReaderUnreachableError } from '../services/logReaderErrors';
import config from '../config';

const router = Router();
const adminOnly = requireRole('admin');
router.use(requireAuth, adminOnly);

// ── Host resource helpers (generic Linux -same as WTNF's) ──────────────────
function getMemoryInfo(): { total_mb: number; free_mb: number; used_mb: number; used_pct: number } {
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    const getKb = (key: string) => {
      const match = raw.split('\n').find(l => l.startsWith(key));
      return match ? parseInt(match.split(/\s+/)[1]) : 0;
    };
    const total     = getKb('MemTotal:')     * 1024;
    const available = getKb('MemAvailable:') * 1024;
    const used      = total - available;
    return {
      total_mb: Math.round(total     / 1024 / 1024),
      free_mb:  Math.round(available / 1024 / 1024),
      used_mb:  Math.round(used      / 1024 / 1024),
      used_pct: total > 0 ? Math.round((used / total) * 100) : 0,
    };
  } catch {
    const total = os.totalmem();
    const free  = os.freemem();
    return {
      total_mb: Math.round(total          / 1024 / 1024),
      free_mb:  Math.round(free           / 1024 / 1024),
      used_mb:  Math.round((total - free) / 1024 / 1024),
      used_pct: Math.round(((total - free) / total) * 100),
    };
  }
}

function getDiskInfo(): { used_mb: number; total_mb: number; free_mb: number; used_pct: number } {
  try {
    const output = execSync('df -k /', { encoding: 'utf8' });
    const parts  = output.split('\n')[1].split(/\s+/);
    const total  = parseInt(parts[1]) * 1024;
    const used   = parseInt(parts[2]) * 1024;
    const free   = parseInt(parts[3]) * 1024;
    return {
      total_mb: Math.round(total / 1024 / 1024),
      used_mb:  Math.round(used  / 1024 / 1024),
      free_mb:  Math.round(free  / 1024 / 1024),
      used_pct: total > 0 ? Math.round((used / total) * 100) : 0,
    };
  } catch {
    return { total_mb: 0, used_mb: 0, free_mb: 0, used_pct: 0 };
  }
}

async function getCpuUsage(): Promise<number> {
  try {
    const readStat = () => {
      const line  = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0];
      const parts = line.split(/\s+/).slice(1).map(Number);
      const idle  = parts[3];
      const total = parts.reduce((a, b) => a + b, 0);
      return { idle, total };
    };
    const s1 = readStat();
    await new Promise(r => setTimeout(r, 250));
    const s2 = readStat();
    const dIdle  = s2.idle  - s1.idle;
    const dTotal = s2.total - s1.total;
    return dTotal > 0 ? Math.round(((dTotal - dIdle) / dTotal) * 100) : 0;
  } catch {
    return 0;
  }
}

// ── Plain warnings for risky or broken settings (#84) ────────────────────
router.get('/config-warnings', (_req: Request, res: Response) => {
  res.json({ warnings: getConfigWarnings() });
});

// ── System health ─────────────────────────────────────────────────────────
router.get('/health', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const { rows: [dbStats] } = await query<{ db_size: string; active_queries: string }>(
      `SELECT
        pg_size_pretty(pg_database_size(current_database())) AS db_size,
        (SELECT COUNT(*) FROM pg_stat_activity WHERE state = 'active') AS active_queries`
    );

    const { rows: endpoints } = await query(
      `SELECT id, name, aor, status, last_seen_at, last_error, last_latency_ms
       FROM intercom_endpoints WHERE enabled = TRUE ORDER BY name`
    );

    const tableSizes = await getTableSizes(query);

    // pbx-core reachability -genuinely new vs. WTNF, since Parley's
    // actual "is the phone system up" signal lives in pbx-core's own
    // in-memory admin endpoint, not the DB. Same fetch+timeout pattern as
    // pbxCoreService.ts.
    let pbxCore: { reachable: boolean; registrations?: number; calls?: number; error?: string };
    try {
      const resp = await fetch(`${config.pbxBaseUrl}/status`, {
        signal: AbortSignal.timeout(3000),
        headers: { Authorization: `Bearer ${config.internalToken}` },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const body = await resp.json() as { registrations: unknown[]; calls: unknown[] };
      pbxCore = { reachable: true, registrations: body.registrations.length, calls: body.calls.length };
    } catch (err) {
      pbxCore = { reachable: false, error: (err as Error).message };
    }

    const [cpuPct, memInfo, diskInfo] = await Promise.all([getCpuUsage(), Promise.resolve(getMemoryInfo()), Promise.resolve(getDiskInfo())]);
    const uptime = process.uptime();
    const mem    = process.memoryUsage();

    res.json({
      timestamp: new Date().toISOString(),
      backend: {
        uptime_seconds:  Math.round(uptime),
        uptime_human:    `${Math.floor(uptime/3600)}h ${Math.floor((uptime%3600)/60)}m`,
        memory_mb:       Math.round(mem.heapUsed / 1024 / 1024),
        memory_total_mb: Math.round(mem.heapTotal / 1024 / 1024),
        node_version:    process.version,
      },
      host: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch:     os.arch(),
      },
      system: {
        cpu_pct:       cpuPct,
        cpu_count:     os.cpus().length,
        mem_used_mb:   memInfo.used_mb,
        mem_total_mb:  memInfo.total_mb,
        mem_free_mb:   memInfo.free_mb,
        mem_used_pct:  memInfo.used_pct,
        disk_used_mb:  diskInfo.used_mb,
        disk_total_mb: diskInfo.total_mb,
        disk_free_mb:  diskInfo.free_mb,
        disk_used_pct: diskInfo.used_pct,
      },
      endpoints,
      pbx_core: pbxCore,
      database: {
        size:           dbStats.db_size,
        active_queries: parseInt(dbStats.active_queries),
        table_sizes:    tableSizes,
      },
    });
  } catch (e) { next(e); }
});

// ── Audit log ─────────────────────────────────────────────────────────────
router.get('/audit', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const limit  = Math.min(parseInt(req.query.limit as string || '100'), 500);
    const offset = parseInt(req.query.offset as string || '0');
    const entity = req.query.entity_type as string | undefined;
    const actor  = req.query.actor as string | undefined;
    const from   = req.query.from as string | undefined;   // ISO date/time
    const to     = req.query.to as string | undefined;
    const kind   = req.query.kind as string | undefined;   // calls | signins | changes | deletions
    const KINDS: Record<string, string[]> = {
      calls: ['call_start', 'call_end', 'page', 'group_join', 'group_leave'],
      signins: ['login', 'logout'],
      changes: ['create', 'update', 'ptt_grant', 'ptt_release'],
      deletions: ['delete'],
    };

    const conditions: string[] = [];
    const values: unknown[] = [];
    let i = 1;

    if (entity) { conditions.push(`a.entity_type = $${i++}`); values.push(entity); }
    // Who: the actor as recorded (an email or an extension) or, for
    // intercom-client users, their name.
    if (actor)  { conditions.push(`(a.actor ILIKE $${i} OR du.name ILIKE $${i})`); i++; values.push(`%${actor}%`); }
    if (from && !isNaN(Date.parse(from))) { conditions.push(`a.event_time >= $${i++}`); values.push(new Date(from)); }
    if (to && !isNaN(Date.parse(to)))     { conditions.push(`a.event_time < $${i++}`);  values.push(new Date(to)); }
    if (kind && KINDS[kind]) { conditions.push(`a.action = ANY($${i++})`); values.push(KINDS[kind]); }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    // Names for the console: the actor's (an intercom-client user, by
    // extension) and the entity's (a person or a group, by id).
    const joins = `
       LEFT JOIN intercom_directory_users du ON du.extension = a.actor
       LEFT JOIN intercom_directory_users eu ON a.entity_type = 'directory_user' AND eu.id::text = a.entity_id::text
       LEFT JOIN intercom_groups eg ON a.entity_type = 'group' AND eg.id::text = a.entity_id::text`;

    const { rows } = await query(
      `SELECT a.id, a.event_time, a.actor, a.entity_type, a.entity_id, a.action,
              a.before_state, a.after_state, a.metadata, a.source_ip,
              du.name AS actor_name, COALESCE(eu.name, eg.name) AS entity_name
       FROM audit_log a ${joins}
       ${where}
       ORDER BY a.event_time DESC
       LIMIT $${i++} OFFSET $${i++}`,
      [...values, limit, offset]
    );

    const { rows: [{ count }] } = await query<{ count: string }>(
      `SELECT COUNT(*) FROM audit_log a ${joins} ${where}`,
      values
    );

    res.json({ rows, total: parseInt(count), limit, offset });
  } catch (e) { next(e); }
});

// ── Container log viewer ──────────────────────────────────────────────────
// The services whose logs can be shown. log-reader (#37) keeps the same
// list and maps names to containers itself; this one is checked first so an
// unknown name is a plain 404 without a round trip.
const SERVICE_CONTAINERS: Record<string, string> = {
  postgres:             'parley-postgres',
  'controller-backend': 'parley-controller-backend',
  'controller-frontend': 'parley-controller-frontend',
  'pbx-core':           'parley-pbx-core',
  rtpengine:            'parley-rtpengine',
  freeswitch:           'parley-freeswitch',
  transcriber:          'parley-transcriber',
};

// podman's libpod logs endpoint has been observed (this build) to return
// plain newline-delimited text, not docker-compat's 8-byte multiplexed
// frame header -but strip a frame header defensively if one shows up, so
// this doesn't silently render binary junk if that ever differs.
function stripMultiplexFraming(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] <= 2 && buf[1] === 0 && buf[2] === 0 && buf[3] === 0) {
    let out = '';
    let offset = 0;
    while (offset + 8 <= buf.length) {
      const frameLen = buf.readUInt32BE(offset + 4);
      out += buf.toString('utf8', offset + 8, offset + 8 + frameLen);
      offset += 8 + frameLen;
    }
    return out;
  }
  return buf.toString('utf8');
}

// Asks log-reader (#37), the only container with the podman socket; it
// takes the service name, not a container name, and checks it itself.
// LOG_READER_URL may be https:// (issue #35, log-reader TLS); the matching
// module is picked from the scheme, and the CA comes from NODE_EXTRA_CA_CERTS.
function fetchContainerLogs(service: string, lines: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const transport = config.logReaderUrl.startsWith('https:') ? https : http;
    const req = transport.request(`${config.logReaderUrl}/logs/${encodeURIComponent(service)}?lines=${lines}`, {
      method: 'GET', timeout: 10_000,
      headers: { Authorization: `Bearer ${config.internalToken}` },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(logReaderStatusError(res.statusCode, Buffer.concat(chunks).toString('utf8')));
          return;
        }
        resolve(stripMultiplexFraming(Buffer.concat(chunks)));
      });
    });
    req.on('timeout', () => req.destroy(new Error('log-reader timed out')));
    req.on('error', (e) => reject(logReaderUnreachableError(e.message)));
    req.end();
  });
}

router.get('/logs/:service', async (req: Request, res: Response, next: NextFunction) => {
  const containerName = SERVICE_CONTAINERS[req.params.service];
  if (!containerName) return res.status(404).json({ error: 'Unknown service' });

  try {
    const lineCount = Math.min(Math.max(parseInt(req.query.lines as string || '100') || 100, 1), 1000);
    const output = await fetchContainerLogs(req.params.service, lineCount);
    const allLines = output.split('\n').filter(Boolean);
    const errors = allLines.filter(l =>
      l.toLowerCase().includes('error') || l.toLowerCase().includes('warn') || l.toLowerCase().includes('fatal')
    ).slice(-50);
    res.json({ lines: allLines, errors, service: req.params.service });
  } catch (e) { next(e); }
});

export default router;
