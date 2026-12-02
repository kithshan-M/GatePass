import type { Schema, Query, Aggregate } from 'mongoose';
import { Types } from 'mongoose';

/**
 * Tenant isolation, enforced once for every tenant-owned model.
 *
 * Adds a required, indexed `orgId` and rejects any query or aggregation that
 * does not filter by `orgId`. A handler that forgets to scope a query fails
 * loudly in development and tests instead of leaking another tenant's data.
 *
 * Queries that legitimately span tenants (e.g. "which orgs am I a member of")
 * must opt out explicitly: `Model.find(filter).setOptions({ crossTenant: true })`.
 */
export function tenantScoped(schema: Schema): void {
  schema.add({
    orgId: { type: Types.ObjectId, ref: 'Organization', required: true, index: true },
  });

  const queryOps =
    /^(find|findOne|countDocuments|updateOne|updateMany|deleteOne|deleteMany|findOneAndUpdate|findOneAndDelete|findOneAndReplace|replaceOne|distinct)$/;

  // Document operations (doc.deleteOne(), doc.save()) run internal queries filtered by _id.
  // Mongoose adds a document's `$where` to those queries, so stamping each document with
  // its own orgId keeps them tenant-scoped and lets them pass the check below.
  const stampTenant = (doc: { orgId?: unknown; $where?: Record<string, unknown> }) => {
    if (doc.orgId != null) doc.$where = { ...doc.$where, orgId: doc.orgId };
  };
  schema.post('init', stampTenant);
  schema.pre('save', function () {
    stampTenant(this);
  });

  schema.pre<Query<unknown, unknown>>(queryOps, { document: false, query: true }, function () {
    if (this.getOptions().crossTenant) return;
    const filter = this.getFilter();
    if (filter.orgId === undefined || filter.orgId === null) {
      const op = (this as unknown as { op?: string }).op ?? 'query';
      throw new TenantScopeError(`${this.model.modelName}.${op}`);
    }
  });

  schema.pre('aggregate', function (this: Aggregate<unknown>) {
    if (this.options.crossTenant) return;
    const first = this.pipeline()[0] as { $match?: { orgId?: unknown } } | undefined;
    if (first?.$match?.orgId === undefined) {
      throw new TenantScopeError('aggregate (first stage must be $match on orgId)');
    }
  });
}

export class TenantScopeError extends Error {
  constructor(operation: string) {
    super(`Tenant-scoped query without orgId: ${operation}`);
    this.name = 'TenantScopeError';
  }
}

declare module 'mongoose' {
  interface QueryOptions {
    /** Skip the tenantScoped plugin's orgId check for this query. */
    crossTenant?: boolean;
  }
  interface AggregateOptions {
    crossTenant?: boolean;
  }
}
