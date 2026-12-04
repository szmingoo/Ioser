import type { WdaClient } from './wda';
import type { UiNode, UiSnapshot } from './ios-ui';
import { tapBox } from './stability-engine';

// The iOS guide mirrors Androider's rule-based login detection, but reads the
// WDA accessibility snapshot instead of the Android hierarchy. It is a best
// effort helper: native forms with common labels are recognised, custom-drawn
// or WebView forms need extra rules, and the guide never invents credentials.
const USERNAME_HINT = /账号|账户|用户名|手机号|邮箱|登录名|user ?name|email|phone|mobile|login ?id|account/i;
const PASSWORD_HINT = /密码|口令|password|passwd|pwd/i;
const LOGIN_ACTION = /登录|登陆|登入|登\s*录|提交|进入|确定|确认|下一步|继续|开始|sign\s*in|log\s*in|login|signin|submit|enter|confirm|continue|next|go/i;
const NOT_ACTION = /取消|返回|重置|关闭|退出|忘记|注册|cancel|back|reset|exit|forget|sign\s*up/i;
const LOGIN_ERROR = /失败|错误|不存在|不正确|无效|超时|网络异常|invalid|incorrect|error/i;
const PASSWORD_CHANGE = /新密码|原密码|旧密码|确认密码|重设密码|(?:new|current|old|confirm|reset)[._ -]*password|password[._ -]*(?:new|current|old|confirmation)/i;

const textOf = (node: UiNode) => `${node.description} ${node.text} ${node.resource}`;
const editable = (node: UiNode) => node.enabled !== false && /TextField|TextView/.test(node.kind);

export class LoginScreen {
  readonly fields: UiNode[];
  readonly passwordFields: UiNode[];
  readonly accountFields: UiNode[];
  readonly credentialFields: UiNode[];
  readonly loginButtons: UiNode[];
  readonly errors: string[];

  constructor(snapshot: UiSnapshot) {
    const nodes = snapshot.nodes.filter(node => node.enabled !== false);
    this.fields = nodes.filter(editable);
    this.passwordFields = this.fields.filter(node => /SecureTextField/.test(node.kind) || PASSWORD_HINT.test(textOf(node)));
    this.accountFields = this.fields.filter(node => !this.passwordFields.includes(node) && USERNAME_HINT.test(textOf(node)));
    this.credentialFields = this.fields.filter(node => this.passwordFields.includes(node) || this.accountFields.includes(node));
    this.loginButtons = nodes.filter(node => node.clickable && !this.fields.includes(node) && LOGIN_ACTION.test(textOf(node)) && !NOT_ACTION.test(textOf(node)));
    this.errors = nodes.filter(node => !node.clickable && !this.fields.includes(node) && LOGIN_ERROR.test(node.text)).map(node => node.text.trim()).slice(0, 5);
  }

  isLoginPage() {
    if (!this.loginButtons.length) return false;
    if (this.passwordFields.length > 1 || this.passwordFields.some(node => PASSWORD_CHANGE.test(textOf(node)))) return false;
    if (this.accountFields.length && this.passwordFields.length) return true;
    // In-app credential forms often expose only one labelled input, or a
    // masked field without a hint.
    return this.credentialFields.length > 0;
  }

}

export type LoginStatus = 'submitted' | 'skipped' | 'failed';
export type LoginPhase = 'wait' | 'fill_account' | 'fill_password' | 'submit' | 'verify';
export type LoginReport = { status?: string; reason?: string; phase: LoginPhase };

export class LoginGuide {
  phase: LoginPhase = 'wait';
  done = false;
  status?: LoginStatus;
  reason?: string;
  private waits = 0;
  private verifyWaits = 0;
  private readyTicks = 0;

  constructor(private username: string, private password: string, private report: (detail: LoginReport) => void = () => {}) {}

  get result() {
    return { status: this.status || 'failed', ...(this.reason ? { reason: this.reason } : {}) };
  }

  private finish(status: LoginStatus, reason?: string) {
    this.done = true; this.status = status; this.reason = reason;
    this.report({ status, reason, phase: this.phase });
  }

  rearm(snapshot: UiSnapshot) {
    if (!this.done || !['skipped', 'submitted'].includes(this.status || '')) return false;
    if (!new LoginScreen(snapshot).isLoginPage()) return false;
    this.done = false; this.status = undefined; this.reason = undefined;
    this.phase = 'fill_account'; this.waits = 0; this.verifyWaits = 0;
    this.readyTicks = 0;
    return true;
  }

  private async write(client: WdaClient, node: UiNode, value: string) {
    await tapBox(client, node.box);
    const focused = await client.session<any>('/element/active');
    const id = focused?.['element-6066-11e4-a52e-4f735466cecf'] || focused?.ELEMENT;
    if (!id) throw new Error('自动登录未找到当前输入焦点。');
    const route = `/element/${encodeURIComponent(id)}`;
    const kind = await client.session<string>(`${route}/attribute/type`);
    if (kind !== node.kind || (node.resource && await client.session<string>(`${route}/attribute/name`) !== node.resource)) {
      throw new Error('自动登录的输入焦点与目标字段不符。');
    }
    await client.session(`${route}/clear`, 'POST', {});
    await client.session(`${route}/value`, 'POST', { value: [...value] });
  }

  async advance(snapshot: UiSnapshot, client: WdaClient): Promise<boolean> {
    if (this.done) return false;
    const screen = new LoginScreen(snapshot);
    this.waits++;
    if (this.waits > 40) {
      const reasons = { wait: '未能确认应用页面已就绪', fill_account: '无法清空并填写账号输入框', fill_password: '无法清空并填写密码输入框', submit: '未能提交登录表单', verify: '提交后未能确认登录结果' };
      this.finish('failed', reasons[this.phase]);
      return false;
    }
    const hasContent = snapshot.nodes.some(node => !/Application|Window/.test(node.kind));
    const isForm = screen.isLoginPage();

    if (this.phase === 'wait') {
      if (!isForm) {
        this.readyTicks = hasContent ? this.readyTicks + 1 : 0;
        if (this.readyTicks >= 5) this.finish('skipped', '未发现登录表单');
        return false;
      }
      this.phase = 'fill_account';
    }
    if (this.phase === 'verify' && screen.errors.length) {
      this.finish('failed', `登录失败：${screen.errors[0].slice(0, 80)}`);
      return false;
    }
    if (!isForm) {
      if (this.phase === 'verify' && hasContent && !screen.credentialFields.length) this.finish('submitted');
      return false;
    }

    if (this.phase === 'fill_account') {
      const account = screen.accountFields[0];
      if (account) await this.write(client, account, this.username);
      this.phase = 'fill_password';
      if (account) return true;
    }
    if (this.phase === 'fill_password') {
      const password = screen.passwordFields[0];
      if (password) await this.write(client, password, this.password);
      this.phase = 'submit';
      if (password) return true;
    }
    if (this.phase === 'submit') {
      try { await client.session('/wda/keyboard/dismiss', 'POST', {}); } catch { /* No keyboard is fine. */ }
      await tapBox(client, screen.loginButtons[0].box);
      this.phase = 'verify';
      return true;
    }
    if (this.phase === 'verify') {
      this.verifyWaits++;
      if (this.verifyWaits >= 8) this.finish('failed', '提交后仍停留在登录页');
    }
    return false;
  }
}
