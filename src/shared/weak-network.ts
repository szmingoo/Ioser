export const weakNetworkProfiles = {
  constrained: { label: '带宽受限', downKbps: 2048, upKbps: 512, lossPercent: 0 },
  unstable: { label: '限速与丢包', downKbps: 1024, upKbps: 256, lossPercent: 3 },
  severe: { label: '极弱网络', downKbps: 256, upKbps: 128, lossPercent: 8 }
} as const;

export type WeakNetworkProfileId = keyof typeof weakNetworkProfiles;

export const weakNetworkSetupLabels = {
  applying: '正在限流', applied: '规则已核验', failed: '限流失败'
} as const;
export const weakNetworkRestorationLabels = {
  pending: '等待恢复', restored: '已核实恢复', unverified: '待核实恢复'
} as const;

export interface WeakNetworkEvidence {
  address: string;
  packageName: string;
  setup: keyof typeof weakNetworkSetupLabels;
  restoration: keyof typeof weakNetworkRestorationLabels;
}

export function weakNetworkProfileLabel(id: WeakNetworkProfileId) {
  const { downKbps, upKbps, lossPercent } = weakNetworkProfiles[id];
  return `下载 ${downKbps} kbps · 上传 ${upKbps} kbps · 双向丢包 ${lossPercent}%`;
}

export function weakNetworkLabel(id: WeakNetworkProfileId) {
  return `${weakNetworkProfiles[id].label} · ${weakNetworkProfileLabel(id)}`;
}
