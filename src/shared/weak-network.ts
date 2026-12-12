export const weakNetworkProfiles = {
  constrained: { label: '带宽受限', downKbps: 2048, upKbps: 512, lossPercent: 0 },
  unstable: { label: '限速与丢包', downKbps: 1024, upKbps: 256, lossPercent: 3 },
  severe: { label: '极弱网络', downKbps: 256, upKbps: 128, lossPercent: 8 }
} as const;

export type WeakNetworkProfileId = keyof typeof weakNetworkProfiles;

export function weakNetworkLabel(id: WeakNetworkProfileId) {
  const { label, downKbps, upKbps, lossPercent } = weakNetworkProfiles[id];
  return `${label} · 下载 ${downKbps} kbps · 上传 ${upKbps} kbps · 双向丢包 ${lossPercent}%`;
}
