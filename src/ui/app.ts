import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { UsageDashboardPayload } from '../shared/types.js';
import { createDashboardController } from './dashboard.js';

const app = new App({ name: 'Antigravity Usage Bar', version: '2.42.0' }, {});

const controller = createDashboardController({
  async refresh(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_refresh',
      arguments: args,
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
  async queryRange(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_query_range',
      arguments: args,
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
  async setPreferences(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_set_preferences',
      arguments: args,
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
  async syncModelDial(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_sync_modeldial',
      arguments: args,
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
  async checkUpdate(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_check_update',
      arguments: { ...args, force: true },
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
  async applyUpdate(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_apply_update',
      arguments: args,
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
  async resetCalibration(args) {
    const res = await app.callServerTool({
      name: 'usage_bar_reset_calibration',
      arguments: args,
    });
    return res?.structuredContent as unknown as UsageDashboardPayload;
  },
});

app.ontoolinput = () => {
  if (!controller.getState().payload) {
    controller.setLoading(true);
  }
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent as UsageDashboardPayload | undefined;
  if (sc && sc.quota) {
    controller.applyPayload(sc);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init(): Promise<void> {
  controller.mount();
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    setTimeout(() => {
      if (!controller.getState().payload) {
        void controller.triggerRefresh(false);
      }
    }, 350);
  } catch (err) {
    controller.setError(
      `未能连接到 Antigravity 宿主上下文: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

void init();
