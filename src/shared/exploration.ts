import type { StabilityOptions } from './types';

export const explorationStillEvents = 100;
export const explorationCrudLabels = { create: '新建', save: '保存', edit: '编辑', delete: '删除' } as const;
export type ExplorationCrudStep = keyof typeof explorationCrudLabels;
export function formatExplorationCrud(verified: readonly ExplorationCrudStep[] = []) {
  return (Object.keys(explorationCrudLabels) as ExplorationCrudStep[]).map(step =>
    `${explorationCrudLabels[step]} ${verified.includes(step) ? '已验证' : '未验证'}`).join(' · ');
}
export function validExplorationLogin(login: StabilityOptions['login']): login is NonNullable<StabilityOptions['login']> {
  return !!login && typeof login.username === 'string' && login.username.trim().length > 0 && typeof login.password === 'string' && login.password.length > 0;
}

export function emptyExplorationLogin(login: StabilityOptions['login']) {
  return login === undefined || (!!login && typeof login.username === 'string' && !login.username.trim() && login.password === '');
}

export function validOptionalExplorationLogin(login: StabilityOptions['login']) {
  return emptyExplorationLogin(login) || validExplorationLogin(login);
}
