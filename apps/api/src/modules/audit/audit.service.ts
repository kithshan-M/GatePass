import type { Request } from 'express';
import { Types } from 'mongoose';
import type { Logger } from '../../lib/logger.js';
import { UserModel } from '../users/user.model.js';
import { AuditModel, type AuditAction, type AuditTargetType } from './audit.model.js';

export interface AuditInput {
  orgId: string;
  actorId: string;
  action: AuditAction;
  target: { type: AuditTargetType; id: string; label?: string | null };
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** Who acted and from where, as the routes know it. */
export const auditContext = (req: Request) => ({
  orgId: req.tenant!.orgId,
  actorId: req.auth!.userId,
  ip: req.ip ?? null,
});

/** One person as the log shows them; deleted accounts show as such. */
interface Person {
  id: string;
  name: string;
  email: string | null;
  deleted: boolean;
}

export class AuditLog {
  constructor(private readonly logger: Logger) {}

  /**
   * Records an action that has already happened. A failure to write is
   * logged (with the whole entry, so it isn't lost) rather than failing a
   * request whose change is already made.
   */
  async record(input: AuditInput): Promise<void> {
    try {
      await AuditModel.create({
        orgId: input.orgId,
        actorId: input.actorId,
        action: input.action,
        target: { ...input.target, label: input.target.label ?? null },
        details: input.details ?? {},
        ip: input.ip ?? null,
      });
    } catch (err) {
      this.logger.error({ err, audit: input }, 'Could not write an audit log entry');
    }
  }

  /** Newest first, a page at a time: pass the last entry's id as `before`. */
  async list(orgId: string, query: { action?: AuditAction; before?: string; limit: number }) {
    const filter: Record<string, unknown> = { orgId };
    if (query.action) filter.action = query.action;
    if (query.before) filter._id = { $lt: new Types.ObjectId(query.before) };
    const rows = await AuditModel.find(filter)
      .sort({ _id: -1 })
      .limit(query.limit + 1)
      .lean();
    const page = rows.slice(0, query.limit);

    const userIds = new Set<string>();
    for (const row of page) {
      userIds.add(row.actorId.toString());
      if (row.target.type === 'user' && Types.ObjectId.isValid(row.target.id)) {
        userIds.add(row.target.id);
      }
    }
    const people = new Map<string, Person>(
      (
        await UserModel.find({ _id: { $in: [...userIds] } })
          .select({ name: 1, email: 1, deletedAt: 1 })
          .lean()
      ).map((u) => {
        const deleted = u.deletedAt != null;
        return [
          u._id.toString(),
          { id: u._id.toString(), name: u.name, email: deleted ? null : u.email, deleted },
        ];
      }),
    );
    const person = (id: string): Person =>
      people.get(id) ?? { id, name: 'Deleted user', email: null, deleted: true };

    return {
      entries: page.map((row) => ({
        id: row._id.toString(),
        action: row.action,
        actor: person(row.actorId.toString()),
        target: {
          type: row.target.type,
          id: row.target.id,
          label:
            row.target.type === 'user' ? person(row.target.id).name : (row.target.label ?? null),
          ...(row.target.type === 'user' && { email: person(row.target.id).email }),
        },
        details: row.details ?? {},
        ip: row.ip,
        createdAt: row.createdAt,
      })),
      nextBefore: rows.length > query.limit ? page[page.length - 1]!._id.toString() : null,
    };
  }
}
