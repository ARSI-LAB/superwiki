import { useEffect, useRef, useState } from 'react';
import { errorText } from './model';
import { useWorkbench } from './workbench';

export function useSettingsSave() {
  const { save } = useWorkbench();
  const pending = useRef<Promise<string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    const flush = async () => {
      const input = document.activeElement;
      if (input instanceof HTMLInputElement && input.hasAttribute('data-save-setting')) input.blur();
      const error = await pending.current;
      if (error) throw Error(error);
    };
    save.current = flush;
    return () => {
      if (save.current === flush) save.current = null;
    };
  }, [save]);

  async function saveSetting(write: () => Promise<void>) {
    setSaving(true);
    if (!pending.current) setSaveError('');
    // A later write may change an unrelated setting. Keep the first failure
    // visible to every action waiting for this batch of saves.
    const queued = (pending.current ?? Promise.resolve('')).then(async (previousError) => {
      try {
        await write();
        return previousError;
      } catch (error) {
        return previousError || '设置未保存。' + errorText(error);
      }
    });
    pending.current = queued;
    const error = await queued;
    if (pending.current === queued) {
      pending.current = null;
      setSaveError(error);
      setSaving(false);
    }
  }

  return { saveSetting, saving, saveError };
}

export type SaveSetting = ReturnType<typeof useSettingsSave>['saveSetting'];
