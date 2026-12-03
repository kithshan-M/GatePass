import type { Redis } from 'ioredis';
import type { Config } from '../../config/env.js';
import type { PaymentProvider } from './provider.js';
import { SimulatedProvider } from './simulated.js';
import { StripeProvider } from './stripe.js';

/** Config validation guarantees the Stripe keys exist when the provider is Stripe. */
export function createPaymentProvider(config: Config, redis: Redis): PaymentProvider {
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
