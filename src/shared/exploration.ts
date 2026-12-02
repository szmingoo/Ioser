export const explorationStillEvents = 100;
export const explorationCrudLabels = { create: '新建', save: '保存', edit: '编辑', delete: '删除' } as const;
export type ExplorationCrudStep = keyof typeof explorationCrudLabels;
export function formatExplorationCrud(verified: readonly ExplorationCrudStep[] = []) {
  return (Object.keys(explorationCrudLabels) as ExplorationCrudStep[]).map(step =>
    `${explorationCrudLabels[step]} ${verified.includes(step) ? '已验证' : '未验证'}`).join(' · ');
}
