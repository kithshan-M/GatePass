import { useState } from 'react';
import { ApiError } from '../api/client';
import { useT } from '../i18n';

/** Holds the last API error from a form submit and exposes per-field messages. */
export function useFormError() {
  const [error, setError] = useState<unknown>(null);
  const { t } = useT();
  const apiError = error instanceof ApiError ? error : null;
  return {
    setError,
    clear: () => setError(null),
    field: (name: string) => apiError?.fieldError(name),
    issue: (path: string) => apiError?.issue(path),
    /** A form-level message, unless the error is already shown next to fields. */
    message:
      error === null
        ? null
        : apiError
          ? apiError.details?.fieldErrors && Object.keys(apiError.details.fieldErrors).length > 0
            ? null
            : apiError.message
          : t('common.error'),
  };
}
