import { Schema, Types, model } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { TenantScopeError, tenantScoped } from '../src/lib/tenantScope.js';

// orgId is added by the plugin; declare it so TypeScript knows about it.
const widgetSchema = new Schema<{ name?: string; orgId: Types.ObjectId }>({ name: String });
widgetSchema.plugin(tenantScoped);
const Widget = model('TenantScopeTestWidget', widgetSchema);

describe('tenantScoped plugin', () => {
  const orgA = new Types.ObjectId();
  const orgB = new Types.ObjectId();

  it('requires orgId on documents', async () => {
    await expect(Widget.create({ name: 'no org' })).rejects.toThrow(/orgId/);
  });

  it('rejects queries that do not filter by orgId', async () => {
    await expect(Widget.find({ name: 'x' })).rejects.toThrow(TenantScopeError);
    await expect(Widget.findOne({})).rejects.toThrow(TenantScopeError);
    await expect(Widget.countDocuments()).rejects.toThrow(TenantScopeError);
    await expect(Widget.updateMany({}, { name: 'y' })).rejects.toThrow(TenantScopeError);
    await expect(Widget.deleteMany({})).rejects.toThrow(TenantScopeError);
    await expect(Widget.findOneAndUpdate({}, { name: 'y' })).rejects.toThrow(TenantScopeError);
  });

  it('returns only the requested tenant’s data', async () => {
    await Widget.create([
      { orgId: orgA, name: 'a1' },
      { orgId: orgA, name: 'a2' },
      { orgId: orgB, name: 'b1' },
    ]);
    const names = (await Widget.find({ orgId: orgA }).lean()).map((w) => w.name).sort();
    expect(names).toEqual(['a1', 'a2']);
  });

  it('allows explicit cross-tenant queries', async () => {
    await Widget.create([
      { orgId: orgA, name: 'a' },
      { orgId: orgB, name: 'b' },
    ]);
    expect(await Widget.find({}).setOptions({ crossTenant: true })).toHaveLength(2);
  });

  it('still allows document-level deletes of loaded docs', async () => {
    const widget = await Widget.create({ orgId: orgA, name: 'a' });
    await widget.deleteOne();
    expect(await Widget.countDocuments({ orgId: orgA })).toBe(0);
  });

  it('requires aggregations to start with $match on orgId', async () => {
    await expect(Widget.aggregate([{ $group: { _id: null } }])).rejects.toThrow(TenantScopeError);
    await expect(Widget.aggregate([{ $match: { orgId: orgA } }])).resolves.toEqual([]);
  });
});
