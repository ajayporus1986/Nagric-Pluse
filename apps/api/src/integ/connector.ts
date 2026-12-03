/**
 * Connector contract. A connector pulls records from one outside source and hands
 * them back; the runner stores them in integ.raw_records (only when they changed)
 * and logs the run. Connectors never write into other modules' tables: domain
 * modules read raw_records for their connector and map them themselves.
 *
 * Rules every connector follows:
 *   - only official or openly licensed sources, listed in integ.sources;
 *   - never bypass a CAPTCHA, login or rate limit, and respect robots.txt and terms;
 *   - every network call goes through ctx.fetch, which only reaches allow-listed hosts;
 *   - keys come from ctx.key() (an INTEG_KEY_* variable), never from code or the database.
 */
import type { Logger } from 'pino';

export interface ConnectorSettings { enabled: boolean; intervalMinutes: number; baseUrl: string | null; authEnv: string | null }
export interface FetchedRecord { externalId: string; payload: Record<string, unknown> }
export interface ConnectorContext {
  settings: ConnectorSettings;
  cursor: string | null;
  /** fetch restricted to INTEG_ALLOWED_HOSTS (https only), with a timeout. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** The key named by settings.authEnv, or null. */
  key: () => string | null;
  log: Pick<Logger, 'info' | 'warn' | 'error'>;
}
export interface ConnectorBatch { records: FetchedRecord[]; cursorAfter: string | null; partial?: boolean }
export interface Connector {
  code: string;
  /** integ.sources codes this connector reads. */
  sources: string[];
  description: string;
  defaultIntervalMinutes: number;
  /** Fetches one batch. Called repeatedly while it returns a new cursor, up to maxBatches per run. */
  fetchBatch(ctx: ConnectorContext): Promise<ConnectorBatch>;
  maxBatches?: number;
}
