import { useEffect, useState } from 'react';
import type { InstalledApplication } from '../shared/types';

export function useInstalledApplications(deviceId?: string) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ deviceId: string; revision: number; items: InstalledApplication[]; error?: string }>();
  const applications = result?.deviceId === deviceId && result?.revision === revision ? result : undefined;
  useEffect(() => {
    if (!deviceId) return;
    let active = true;
    void window.api.applications(deviceId).then(items => {
      if (active) setResult({ deviceId, revision, items });
    }).catch(error => {
      if (active) setResult({ deviceId, revision, items: [], error: String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '') });
    });
    return () => { active = false; };
  }, [deviceId, revision]);
  return { applications, refresh: () => setRevision(value => value + 1) };
}
