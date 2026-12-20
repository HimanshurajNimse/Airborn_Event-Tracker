import { generateId } from './crypto';

export interface AuditEntryInput {
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
  requestId?: string | null;
}

export async function writeAuditLog(db: D1Database, input: AuditEntryInput): Promise<D1Result> {
  return db
    .prepare(
      `INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, metadata_json, request_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      generateId('aud'),
      input.actorUserId,
      input.action,
      input.targetType,
      input.targetId ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.requestId ?? null,
      new Date().toISOString(),
    )
    .run();
}
