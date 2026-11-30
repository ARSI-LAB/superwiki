import { useEffect, useState } from 'react';
import { useLoaderData } from 'react-router-dom';
import type { curatorLoader } from './loaders';
import { api, errorText } from './model';

export function useCuratorStatus() {
  const initial = useLoaderData<typeof curatorLoader>();
  const [status, setStatus] = useState(initial);
  const [readError, setReadError] = useState('');
  useEffect(() => {
    setStatus(initial);
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.status(initial.repo);
        if (active) {
          setStatus(next);
          setReadError('');
        }
      } catch (error) {
        if (active) setReadError(errorText(error));
      } finally {
        if (active) timer = setTimeout(refresh, 2000);
      }
    }
    timer = setTimeout(refresh, 2000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [initial]);

  return { status, setStatus, readError };
}
