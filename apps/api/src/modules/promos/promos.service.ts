import { Types } from 'mongoose';
import { ConflictError, NotFoundError, validationFailed } from '../../lib/errors.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { EventModel } from '../events/event.model.js';
import type { Discount } from '../orders/pricing.js';
import { PromoCodeModel, toPromo, type PromoCode } from './promo.model.js';
import type { CreatePromoInput, UpdatePromoInput } from './promos.schemas.js';

type StoredPromo = PromoCode & { _id: Types.ObjectId };

/** Promo code problems are reported on the buyer's `promoCode` field. */
const invalid = (message: string) =>
  validationFailed([{ path: 'promoCode', message }], `That promo code ${message}`);

export class PromosService {
  // --- Organizers ---------------------------------------------------------------------

  async list(orgId: string) {
    const promos = await PromoCodeModel.find({ orgId }).sort({ createdAt: -1 }).lean();
    return promos.map(toPromo);
  }

  async create(orgId: string, userId: string, input: CreatePromoInput) {
    await this.assertEvents(orgId, input.eventIds ?? []);
    try {
      const promo = await PromoCodeModel.create({ ...input, orgId, createdBy: userId });
      return toPromo(promo.toObject());
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw validationFailed([{ path: 'code', message: 'is already used by another code' }]);
      }
      throw err;
    }
  }

  async update(orgId: string, promoId: string, input: UpdatePromoInput) {
    const promo = await PromoCodeModel.findOne({ orgId, _id: promoId }).lean();
    if (!promo) throw new NotFoundError('Promo code not found');
    if (input.eventIds) await this.assertEvents(orgId, input.eventIds);
    if (input.maxUses != null && input.maxUses < promo.usedCount) {
      throw validationFailed([
        { path: 'maxUses', message: `can't be below the ${promo.usedCount} uses so far` },
      ]);
    }
    const updated = await PromoCodeModel.findOneAndUpdate(
      { orgId, _id: promoId },
      { $set: input },
      { returnDocument: 'after' },
    ).lean();
    return toPromo(updated!);
  }

  /** Only unused codes can be deleted; used ones are switched off instead, keeping their history. */
  async remove(orgId: string, promoId: string) {
    const result = await PromoCodeModel.deleteOne({ orgId, _id: promoId, usedCount: 0 });
    if (result.deletedCount > 0) return;
    if (!(await PromoCodeModel.exists({ orgId, _id: promoId }))) {
      throw new NotFoundError('Promo code not found');
    }
    throw new ConflictError('This code has been used. Switch it off instead of deleting it.');
  }

  private async assertEvents(orgId: string, eventIds: string[]) {
    if (eventIds.length === 0) return;
    const found = await EventModel.countDocuments({ orgId, _id: { $in: eventIds } });
    if (found !== new Set(eventIds).size) {
      throw validationFailed([
        { path: 'eventIds', message: 'include events of another organization' },
      ]);
    }
  }

  // --- Checkout -----------------------------------------------------------------------

  /** The code a buyer typed, if it can be used for this event now. Throws a field error otherwise. */
  async find(
    orgId: Types.ObjectId | string,
    event: { id: string; currency: string },
    rawCode: string,
    now = new Date(),
  ): Promise<StoredPromo> {
    const code = rawCode.trim().toUpperCase();
    const promo = await PromoCodeModel.findOne({ orgId, code }).lean();
    if (!promo || !promo.active) throw invalid("isn't valid");
    if (promo.startsAt && promo.startsAt > now) throw invalid("isn't valid yet");
    if (promo.endsAt && promo.endsAt <= now) throw invalid('has expired');
    const forEvent =
      promo.eventIds.length === 0 || promo.eventIds.some((id) => id.toString() === event.id);
    if (!forEvent || (promo.kind === 'amount' && promo.currency !== event.currency)) {
      throw invalid("doesn't apply to this event");
    }
    if (promo.maxUses !== null && promo.usedCount >= promo.maxUses)
      throw invalid('has been used up');
    return promo;
  }

  /** Takes one use, atomically, so a limited code can't be used more than allowed. */
  async claim(promo: StoredPromo): Promise<void> {
    const taken = await PromoCodeModel.updateOne(
      {
        orgId: promo.orgId,
        _id: promo._id,
        active: true,
        $or: [{ maxUses: null }, { $expr: { $lt: ['$usedCount', '$maxUses'] } }],
      },
      { $inc: { usedCount: 1 } },
    );
    if (taken.modifiedCount === 0) throw invalid('has been used up');
  }

  /** Gives a use back (the order holding it ended unpaid). */
  async release(orgId: Types.ObjectId | string, promoId: Types.ObjectId | string): Promise<void> {
    await PromoCodeModel.updateOne(
      { orgId, _id: promoId, usedCount: { $gt: 0 } },
      { $inc: { usedCount: -1 } },
    );
  }
}

export function discountOf(promo: Pick<PromoCode, 'kind' | 'percentBps' | 'amount'>): Discount {
  return promo.kind === 'percent'
    ? { kind: 'percent', percentBps: promo.percentBps! }
    : { kind: 'amount', amount: promo.amount! };
}
