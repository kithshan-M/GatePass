import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { PaymentConfig } from '../api/types';
import { useT } from '../i18n';

/** PayHere's sandbox card: any name, expiry date and CVV (support.payhere.lk). */
export const PAYHERE_TEST_CARD = '4916 2175 0161 1292';

/**
 * On every page of a demo site (DEMO_MODE on the API): payments are test-only,
 * with the test card to use. Says nothing when the API doesn't answer.
 */
export function DemoBanner() {
  const { t, rich } = useT();
  const [config, setConfig] = useState<PaymentConfig | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<PaymentConfig>('/payments/config').then(
      (c) => !cancelled && setConfig(c),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);

  if (!config?.demo) return null;
  return (
    <div className="demo-banner" role="note">
      <p>
        {rich('demo.banner', { label: <strong>{t('demo.label')}</strong> })}{' '}
        {config.provider === 'payhere'
          ? rich('demo.payhereCard', { card: <code>{PAYHERE_TEST_CARD}</code> })
          : config.provider === 'simulated'
            ? t('demo.simulated')
            : null}
      </p>
    </div>
  );
}
