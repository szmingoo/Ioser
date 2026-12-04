import { useEffect, useState } from 'react';
import type { InstalledApplication } from '../shared/types';

export function useInstalledApplications(deviceId?: string, userOnly = false) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ deviceId: string; revision: number; userOnly: boolean; items: InstalledApplication[]; error?: string }>();
  const applications = result?.deviceId === deviceId && result?.revision === revision && result.userOnly === userOnly ? result : undefined;
  useEffect(() => {
    if (!deviceId) return;
    let active = true;
    const request = userOnly ? window.api.uninstallableApplications(deviceId) : window.api.applications(deviceId);
    void request.then(items => {
      if (active) setResult({ deviceId, revision, userOnly, items });
    }).catch(error => {
      if (active) setResult({ deviceId, revision, userOnly, items: [], error: String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '') });
    });
    return () => { active = false; };
  }, [deviceId, revision, userOnly]);
  return { applications, refresh: () => setRevision(value => value + 1) };
}
