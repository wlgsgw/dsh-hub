/**
 * 槽元数据（单一来源）：侧栏那条的 id 必须等于主区域面板的 key。
 * 单独成文件，是为了让 index.js 与 README / 测试引用同一个常量而不用互相 import。
 */
export const PANEL_ID = 'dsh-hub';
export const PANEL_NAME = 'dsh-hub';
export const PANEL_ORDER = 35;
export const PANEL_LABEL = 'DSH Hub';
export const PANEL_ROUTE = '/dsh-hub';

export default { PANEL_ID, PANEL_NAME, PANEL_ORDER, PANEL_LABEL, PANEL_ROUTE };
