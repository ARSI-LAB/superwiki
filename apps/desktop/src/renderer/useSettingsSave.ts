import { useEffect, useRef, useState } from 'react';
import { errorText } from './model';
import { useWorkbench } from './workbench';

export function useSettingsSave() {
  const { save } = useWorkbench();
  const pending = useRef(Promise.resolve());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    const flush = () => {
      const input = document.activeElement;
      if (input instanceof HTMLInputElement && input.hasAttribute('data-save-setting')) input.blur();
      return pending.current;
    };
    save.current = flush;
    return () => {
      if (save.current === flush) save.current = null;
    };
  }, [save]);

  function saveSetting(write: () => Promise<void>) {
    setSaving(true);
    const result = pending.current.then(async () => {
      setSaveError('');
      try {
        await write();
        return true;
      } catch (error) {
        setSaveError('设置未保存。' + errorText(error));
        return false;
      }
    });
    const queued = result.then(() => {
      if (pending.current === queued) setSaving(false);
    });
    pending.current = queued;
    return result;
  }

  return { saveSetting, saving, saveError };
}

export type SaveSetting = ReturnType<typeof useSettingsSave>['saveSetting'];
