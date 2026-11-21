/**
 * 模型路由静态表：把 DSH 选择器里的模型 id 换算成「这个区域下真正会被计费的上游模型」。
 *
 * 为什么是静态表：反代 GET /v1/models 只返回自己的目录（catalog），不告诉调用方
 * 当前出网点会把某个 id 改写成什么；改写发生在反代进程内存里的
 * DirectUpstream.activeModelMap()（见 wb-proxy-plugin/src/direct-upstream.mjs:188）。
 * 所以 hub 只能按 /healthz 的 credit.baseURL 推出区域，再用本表算一遍。
 *
 * ⚠️ 同步约定 —— 若反代改映射，这里要同步：
 *   本表 = wb-proxy-plugin/config.json 里
 *     direct.modelMap     （CN：copilot.tencent.com，没有命中 regionModelMaps 时用它）
 *     direct.regionModelMaps['codebuddy.ai'] / ['workbuddy.ai']（海外出网点）
 *   对应关系原样抄过来，不做任何"聪明"的推断。反代新增模型 / 改 key / 改 target，
 *   必须在这个文件里改同一行，否则面板显示的「计费模型」会与实际扣额度的模型不一致
 *   ——那正是用户要修的那个 bug（选了 A 模型，扣了 B 模型的额度）。
 *   改完记得 node --check，并且面板「计费模型」行要重新核对一遍。
 */

/** CN 出网点（copilot.tencent.com）：direct.modelMap 的原样映射。 */
const CN_MAP = {
  'deepseek-flash': 'deepseek-v4-flash',
  'deepseek-v4-pro': 'deepseek-v4-pro',
  'hy4-flash': 'hy4-flash',
  hy4: 'hy4',
  'hunyuan-4': 'hy4',
  hy3: 'hy3',
  'hunyuan-3': 'hy3',
};

/**
 * 海外出网点（codebuddy.ai / workbuddy.ai）：direct.regionModelMaps 的原样映射。
 * 海外站没有 deepseek-v4-flash / deepseek-v4-pro，反代把它们改写成 hy4（仍可用，但
 * 消耗的是海外号额度、计费模型是 hy4，不是选择器上写的那个 CN 模型）。
 */
const OVERSEAS_MAP = {
  'deepseek-flash': 'hy4',
  'deepseek-v4-pro': 'hy4',
  'hy4-flash': 'hy4-flash',
  hy4: 'hy4',
  'hunyuan-4': 'hy4',
  hy3: 'hy3',
  'hunyuan-3': 'hy3',
};

/**
 * 区域 → 该区域原生存在的上游模型集合。
 * 不在集合里的模型，即使能被改写成别的 id（如 CN 模型 → hy4），也算「非原生」：
 * 那笔请求扣的不是选择器上那个模型的额度，面板必须说清楚。
 */
const NATIVE = {
  cn: new Set(['deepseek-v4-flash', 'deepseek-v4-pro', 'hy4-flash', 'hy4', 'hy3']),
  global: new Set(['hy4-flash', 'hy4', 'hy3']),
  intl: new Set(['hy4-flash', 'hy4', 'hy3']),
};

/** 面板/选择器顺序，也是「计费模型」一行的展示顺序。 */
export const ROUTED_MODEL_IDS = ['deepseek-flash', 'deepseek-v4-pro', 'hy4-flash', 'hy4', 'hy3'];

/** 展示名：与 cordis.patch.yml 的 models[].name 对齐（同一批 id）。 */
export const MODEL_NAMES = {
  'deepseek-flash': '[CN] DeepSeek-V4.1-Flash',
  'deepseek-v4-pro': '[CN] DeepSeek-V4-Pro',
  'hy4-flash': '[CN] Hy4 Flash',
  hy4: '[GLOBAL] Hunyuan-4 海外',
  hy3: '[GLOBAL] Hunyuan-3 海外（免费）',
};

function mapFor(region) {
  return region === 'cn' ? CN_MAP : OVERSEAS_MAP;
}

function nativeFor(region) {
  return NATIVE[region] ?? NATIVE.cn;
}

/**
 * @param {'cn'|'intl'|'global'|string} region 出网点区域（来自 /healthz credit.baseURL）
 * @param {string} modelId DSH 侧选择的模型 id
 * @returns {{upstreamModel: string|null, available: boolean, reason: string}}
 *   available=true  该区域原生就有这个上游模型，扣的就是它的额度；
 *   available=false 该区域没有这个上游模型：反代会改写（upstreamModel 给出实际计费的）或直接 400。
 */
export function routeModel(region, modelId) {
  const id = typeof modelId === 'string' ? modelId.trim() : '';
  if (id.length === 0) return { upstreamModel: null, available: false, reason: 'empty model id' };
  const mapped = mapFor(region)[id];
  if (mapped === undefined) {
    return {
      upstreamModel: null,
      available: false,
      reason: '该区域的反代 modelMap 里没有 ' + id + '，请求会 400 或被 quota.fallbackModel 兜底成 hy3',
    };
  }
  const native = nativeFor(region);
  if (native.has(mapped)) {
    const aliased = mapped !== id;
    return {
      upstreamModel: mapped,
      available: true,
      reason: aliased
        ? '别名：' + id + ' 在本区域计费为 ' + mapped + '（额度记到 ' + mapped + '）'
        : '原生：本区域计费模型就是 ' + mapped,
    };
  }
  return {
    upstreamModel: mapped,
    available: false,
    reason: region === 'cn'
      ? '国内站没有 ' + mapped
      : '海外站没有 ' + mapped + '，反代会改写成 ' + mapped + '，扣的是海外号的 ' + mapped + ' 额度',
  };
}

/** 面板一行：「deepseek-flash→deepseek-v4-flash · hy3→hy3（免费兜底）…」 */
export function describeRouting(region, ids = ROUTED_MODEL_IDS) {
  return ids.map((id) => {
    const routed = routeModel(region, id);
    const shown = routed.upstreamModel ?? '不可用';
    return id + '→' + shown + (routed.available ? '' : '（不可用）');
  });
}

/**
 * 整张表，给 state.proxy.modelRouting 用。
 * @param {'cn'|'intl'|'global'|string} region
 */
export function routingTable(region) {
  return ROUTED_MODEL_IDS.map((id) => {
    const routed = routeModel(region, id);
    return {
      id,
      name: MODEL_NAMES[id] ?? id,
      upstreamModel: routed.upstreamModel,
      available: routed.available,
      reason: routed.reason,
    };
  });
}
