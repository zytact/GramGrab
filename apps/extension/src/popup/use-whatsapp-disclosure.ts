import { useCallback, useEffect, useState } from 'react';
import { browser } from '../lib/browser';
import { WHATSAPP_VIEW_RECEIPT_ACKNOWLEDGED_KEY } from '../whatsapp/disclosure';

export type WhatsAppDisclosureState = 'checking' | 'required' | 'dismissed' | 'acknowledged';

/** The one-time view-receipt notice, backed by extension storage. */
export function useWhatsAppDisclosure({
  eligible,
  onAcknowledgeFailed,
}: {
  eligible: boolean;
  onAcknowledgeFailed: () => void;
}) {
  const [answer, setAnswer] = useState<{
    eligible: boolean;
    disclosure: WhatsAppDisclosureState;
  }>();
  const disclosure = answer?.eligible === eligible ? answer.disclosure : 'checking';
  const setDisclosure = useCallback(
    (next: WhatsAppDisclosureState) => setAnswer({ eligible, disclosure: next }),
    [eligible]
  );

  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;
    void browser.storage
      .get(WHATSAPP_VIEW_RECEIPT_ACKNOWLEDGED_KEY)
      .then(stored => {
        if (!cancelled)
          setDisclosure(
            stored[WHATSAPP_VIEW_RECEIPT_ACKNOWLEDGED_KEY] === true ? 'acknowledged' : 'required'
          );
      })
      .catch(() => {
        if (!cancelled) setDisclosure('required');
      });
    return () => {
      cancelled = true;
    };
  }, [eligible, setDisclosure]);

  const acknowledge = useCallback(async () => {
    try {
      await browser.storage.set({ [WHATSAPP_VIEW_RECEIPT_ACKNOWLEDGED_KEY]: true });
      setDisclosure('acknowledged');
    } catch {
      onAcknowledgeFailed();
    }
  }, [onAcknowledgeFailed, setDisclosure]);

  return {
    disclosure,
    acknowledge,
    require: useCallback(() => setDisclosure('required'), [setDisclosure]),
    dismiss: useCallback(() => setDisclosure('dismissed'), [setDisclosure]),
  };
}
