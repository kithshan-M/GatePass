import type { Redis } from 'ioredis';
import type { Config } from '../../config/env.js';
import type { Logger } from '../../lib/logger.js';
import { PayHereProvider } from './payhere.js';
import type { PaymentProvider } from './provider.js';
import { SimulatedProvider } from './simulated.js';
import { StripeProvider } from './stripe.js';

/** Config validation guarantees each provider's settings exist when it is chosen. */
export function createPaymentProvider(
  config: Config,
  redis: Redis,
  logger: Logger,
): PaymentProvider {
  if (config.PAYMENT_PROVIDER === 'payhere') {
    return new PayHereProvider(
      {
        merchantId: config.PAYHERE_MERCHANT_ID!,
        merchantSecret: config.PAYHERE_MERCHANT_SECRET!,
        appId: config.PAYHERE_APP_ID!,
        appSecret: config.PAYHERE_APP_SECRET!,
        env: config.PAYHERE_ENV!,
        notifyUrl:
          config.PAYHERE_NOTIFY_URL ??
          `${config.APP_URL.replace(/\/+$/, '')}/api/v1/payments/payhere/notify`,
      },
      { redis, logger },
    );
  }
  if (config.PAYMENT_PROVIDER === 'stripe') {
    return new StripeProvider(
      config.STRIPE_SECRET_KEY!,
      config.STRIPE_PUBLISHABLE_KEY!,
      config.STRIPE_WEBHOOK_SECRET!,
      { connectWebhookSecret: config.STRIPE_CONNECT_WEBHOOK_SECRET },
    );
  }
  return new SimulatedProvider(redis);
}
