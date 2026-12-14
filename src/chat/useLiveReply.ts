import { useEffect, useRef, useState } from 'react';
import type { SessionClient } from '../auth/client';
import { ReplyStream, Preview } from './stream';

// Live text is transient. Only the saved receipt belongs in history,
// quotes, search and sharing. Dropping a connection never stops the run.
export function useLiveReply(
  client: SessionClient,
  id: string | undefined,
  onEnd: (expired: boolean) => void,
) {
  const [preview, setPreview] = useState<Preview>();
  const reconcile = useRef(onEnd);
  reconcile.current = onEnd;
  useEffect(() => {
    setPreview(undefined);
    if (!id) return;
    let latest: Preview | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = true;
    let detach: (() => void) | undefined;
    const stream = new ReplyStream(
      id,
      value => {
        latest = value;
        if (!timer)
          timer = setTimeout(() => {
            timer = undefined;
            if (current) setPreview(latest);
          }, 48);
      },
      expired => {
        if (!current) return;
        clearTimeout(timer);
        detach?.();
        setPreview(
          !expired && latest
            ? { ...latest, activity: 'Checking for the saved reply…' }
            : undefined,
        );
        reconcile.current(expired);
      },
    );
    try {
      detach = client.streamReply(id, {
        bytes: data => stream.push(data),
        end: status => stream.finish(status === 401 || status === 403),
      });
    } catch {
      // Existing polling also covers a build or server without streaming.
    }
    return () => {
      current = false;
      clearTimeout(timer);
      detach?.();
    };
  }, [client, id]);
  return preview?.id === id ? preview : undefined;
}
