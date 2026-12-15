'use strict';

const DashScopeProvider = require('./dashscope');
const GeminiProvider = require('./gemini');
const DeepSeekProvider = require('./deepseek');
const VolcArkProvider = require('./volcark');
const NvidiaProvider = require('./nvidia');

const VENDOR_MAP = {
  dashscope: DashScopeProvider,
  gemini: GeminiProvider,
  deepseek: DeepSeekProvider,
  volcark: VolcArkProvider,
  nvidia: NvidiaProvider,
};

/**
 * 根据名称获取供应商实例
 * @param {string} name - 供应商名称（不区分大小写）
 * @param {Object} vendorConfigs - 全局 vendor 配置
 * @returns {BaseProvider}
 */
function getProvider(name, vendorConfigs) {
  const key = name.toLowerCase();
  const ProviderClass = VENDOR_MAP[key];
  if (!ProviderClass) {
    const avail = Object.keys(VENDOR_MAP).join(', ');
    throw new Error(`未知供应商 "${name}"，可用: ${avail}`);
  }

  const cfg = vendorConfigs[key];
  if (!cfg || !cfg.apiKey) {
    throw new Error(`供应商 "${name}" 未配置 API Key`);
  }

  return new ProviderClass(cfg);
}

/**
 * 获取所有可用（已配置 API Key）的供应商列表
 */
function getAvailableProviders(vendorConfigs) {
  const list = [];
  for (const [key, ProviderClass] of Object.entries(VENDOR_MAP)) {
    const cfg = vendorConfigs[key];
    if (cfg && cfg.apiKey) {
      const provider = new ProviderClass(cfg);
      list.push({
        id: key,
        name: provider.constructor.displayName || key,
        model: cfg.model || cfg.endpointId,
        asr: !!provider.supportsAsr,
        asrModel: provider.supportsAsr ? (cfg.asrModel || cfg.model) : null,
      });
    }
  }
  return list;
}

// 显示名称映射
DashScopeProvider.displayName = '阿里通义 (DashScope)';
GeminiProvider.displayName = 'Google Gemini';
DeepSeekProvider.displayName = 'DeepSeek';
VolcArkProvider.displayName = '火山方舟 (豆包)';
NvidiaProvider.displayName = 'NVIDIA NIM';

/**
 * 获取支持语音识别的供应商
 * @param {string} [name]
 * @param {Object} vendorConfigs
 */
function getAsrProvider(name, vendorConfigs) {
  if (name) {
    const provider = getProvider(name, vendorConfigs);
    if (!provider.supportsAsr) {
      throw new Error(`供应商 "${name}" 不支持语音识别，可用: dashscope, gemini`);
    }
    return provider;
  }

  for (const key of ['dashscope', 'gemini']) {
    const cfg = vendorConfigs[key];
    if (cfg && cfg.apiKey) {
      return getProvider(key, vendorConfigs);
    }
  }

  throw new Error('没有可用的语音识别供应商（请配置 DashScope 或 Gemini 的 API Key）');
}

module.exports = { getProvider, getAsrProvider, getAvailableProviders, VENDOR_MAP };
