import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError, BadRequestError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { objectId } from '../../lib/validation.js';
import { WebhookSignatureError, type PaymentProvider } from '../payments/provider.js';
import type { OrderJobs, OrdersService } from './orders.service.js';

const idempotencyKey = z
  .string({ error: 'send an Idempotency-Key header' })
  .regex(/^[A-Za-z0-9_-]{8,100}$/, 'use 8-100 letters, digits, - or _ (a UUID works)');
const eventParams = z.object({ eventId: objectId });
const orderParams = z.object({ orderId: objectId });
const simulateBody = z.object({ outcome: z.enum(['succeed', 'decline']) });
const hostedBody = z.object({
  // PayHere needs a valid phone number, e.g. 0771234567 or +94771234567.
  phone: z
    .string()
    .trim()
    .transform((p) => p.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(/^\+?\d{9,15}$/, 'enter a phone number, e.g. 0771234567')),
  city: z.string().trim().max(50).optional(),
});
const promoCode = z
  .string()
  .trim()
  .max(30)
  .optional()
  .transform((c) => c || undefined);
const checkoutBody = z.object({ promoCode }).default({ promoCode: undefined });
const quoteQuery = z.object({ promoCode });

/**
 * Mounted at /api/v1.
 *   GET  /events/:eventId/quote      what your held seats cost: fees, tax, optional ?promoCode=
 *   POST /events/:eventId/checkout   start paying for your held seats (Idempotency-Key header;
 *                                    optional { promoCode })
 *   GET  /orders                     your orders
 *   GET  /orders/:orderId            one order (checks the payment if still pending)
 *   POST /orders/:orderId/cancel     abandon an unpaid order
 *   POST /orders/:orderId/simulate   development only: pay or decline without Stripe
 *   POST /orders/:orderId/hosted-checkout   PayHere: { phone } → the signed form to post to PayHere
 *   GET  /payments/config            which payment provider the browser should load, and
 *                                    whether this is a demo site (test payments only)
 */
export function ordersRouter(
  orders: OrdersService,
  provider: PaymentProvider,
  authenticate: RequestHandler,
  appUrl: string,
  site: { demo: boolean } = { demo: false },
): Router {
  const router = Router();

  router.get('/payments/config', (_req, res) => {
    res.json({
      provider: provider.name,
      publishableKey: provider.publishableKey,
      ...(site.demo && { demo: true }),
    });
  });

  router.get('/events/:eventId/quote', authenticate, async (req, res) => {
    const { eventId } = eventParams.parse(req.params);
    const query = quoteQuery.parse(req.query);
    res.json({ quote: await orders.quote(eventId, req.auth!.userId, query.promoCode) });
  });

  router.post('/events/:eventId/checkout', authenticate, async (req, res) => {
    const { eventId } = eventParams.parse(req.params);
    const parsedKey = idempotencyKey.safeParse(req.get('idempotency-key'));
    if (!parsedKey.success) throw new BadRequestError(parsedKey.error.issues[0]!.message);
    const body = checkoutBody.parse(req.body ?? {});
    res.status(201).json({
      order: await orders.checkout(eventId, req.auth!.userId, parsedKey.data, body.promoCode),
    });
  });

  router.get('/orders', authenticate, async (req, res) => {
    res.json({ orders: await orders.listMine(req.auth!.userId) });
  });

  router.get('/orders/:orderId', authenticate, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    res.json({ order: await orders.get(orderId, req.auth!.userId) });
  });

  router.post('/orders/:orderId/cancel', authenticate, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    res.json({ order: await orders.cancel(orderId, req.auth!.userId) });
  });

  router.post('/orders/:orderId/hosted-checkout', authenticate, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    const { phone, city } = hostedBody.parse(req.body);
    const page = `${appUrl.replace(/\/+$/, '')}/orders/${orderId}`;
    const form = await orders.hostedCheckout(orderId, req.auth!.userId, {
      phone,
      city: city || 'Colombo',
      // PayHere adds no status to either: the order page asks the API.
      returnUrl: `${page}?payment=returned`,
      cancelUrl: `${page}?payment=cancelled`,
    });
    res.set('Cache-Control', 'no-store').json({ form });
  });

  router.post('/orders/:orderId/simulate', authenticate, async (req, res) => {
    const { orderId } = orderParams.parse(req.params);
    const { outcome } = simulateBody.parse(req.body);
    res.json({ order: await orders.simulate(orderId, req.auth!.userId, outcome) });
  });

  return router;
}

/**
 * POST /api/v1/payments/webhook. Needs the raw body for signature checks, so
 * it is mounted before the JSON parser. It only verifies and enqueues; the
 * queue processes each provider event once and retries failures.
 */
export function paymentWebhook(
  provider: PaymentProvider,
  jobs: OrderJobs,
  logger: Logger,
): RequestHandler[] {
  return [
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req, res) => {
      if (provider.name !== 'stripe')
        throw new AppError(404, 'NOT_FOUND', 'Webhooks are not enabled');
      if (!Buffer.isBuffer(req.body)) throw new BadRequestError('Expected a JSON body');
      let event;
      try {
        event = provider.parseWebhook(req.body, req.get('stripe-signature'));
      } catch (err) {
        if (err instanceof WebhookSignatureError) {
          logger.warn({ reason: err.message }, 'Rejected payment webhook');
          throw new BadRequestError(err.message);
        }
        throw err;
      }
      if (event) await jobs.processPayment(event);
      res.json({ received: true });
    },
  ];
}

/**
 * POST /api/v1/payments/payhere/notify: PayHere's server-to-server payment
 * notification (form-encoded, signed with md5sig). Mounted before the body
 * parsers and outside the browser-only origin check. Verifies and enqueues;
 * a bad signature gets 400 and changes nothing.
 */
export function payhereNotify(
  provider: PaymentProvider,
  jobs: OrderJobs,
  logger: Logger,
): RequestHandler[] {
  return [
    express.raw({ type: 'application/x-www-form-urlencoded', limit: '64kb' }),
    async (req, res) => {
      if (provider.name !== 'payhere') {
        throw new AppError(404, 'NOT_FOUND', 'PayHere is not enabled');
      }
      if (!Buffer.isBuffer(req.body)) throw new BadRequestError('Expected a form body');
      let event;
      try {
        event = provider.parseWebhook(req.body, undefined);
      } catch (err) {
        if (err instanceof WebhookSignatureError) {
          logger.warn({ reason: err.message }, 'Rejected PayHere notification');
          throw new BadRequestError(err.message);
        }
        throw err;
      }
      if (event) await jobs.processPayment(event);
      res.type('text/plain').send('OK');
    },
  ];
}
