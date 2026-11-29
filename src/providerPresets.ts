import type { AiProviderPreset } from "./aiProviders";

// Endpoint and model identifiers follow the provider API contracts.
export const providerPresets: AiProviderPreset[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.anthropic.com", protocol: "anthropic", anthropicUrl: "https://api.anthropic.com" },
    ],
  },
  {
    id: "openai",
    name: "OpenAI",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.openai.com/v1", protocol: "openai" },
    ],
  },
  {
    id: "google",
    name: "Google Gemini",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", protocol: "openai" },
    ],
  },
  {
    id: "xai",
    name: "xAI Grok",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.x.ai/v1", protocol: "openai", anthropicUrl: "https://api.x.ai" },
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.deepseek.com", protocol: "openai", anthropicUrl: "https://api.deepseek.com/anthropic" },
    ],
  },
  {
    id: "qwen",
    name: "Qwen / 千问",
    category: "provider",
    editions: [
      { id: "api-cn", name: "API · 中国内地", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
      { id: "api-global", name: "API · International", baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
      { id: "cn", name: "CN", baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1", protocol: "openai", anthropicUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic" },
      { id: "global", name: "Global", baseUrl: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1", protocol: "openai", anthropicUrl: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic" },
    ],
  },
  {
    id: "kimi",
    name: "Kimi / Moonshot",
    category: "provider",
    editions: [
      { id: "coding", name: "Coding", baseUrl: "https://api.kimi.com/coding/v1", protocol: "openai", anthropicUrl: "https://api.kimi.com/coding" },
      { id: "coding-intl", name: "Coding Intl", baseUrl: "https://api.kimi.ai/coding/v1", protocol: "openai", anthropicUrl: "https://api.kimi.ai/coding" },
      { id: "api", name: "API", baseUrl: "https://api.moonshot.cn/v1", protocol: "openai", anthropicUrl: "https://api.moonshot.cn/anthropic" },
      { id: "api-intl", name: "API Intl", baseUrl: "https://api.moonshot.ai/v1", protocol: "openai", anthropicUrl: "https://api.moonshot.ai/anthropic" },
    ],
  },
  {
    id: "glm",
    name: "GLM / 智谱",
    category: "provider",
    editions: [
      { id: "coding", name: "Coding", baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4", protocol: "openai", anthropicUrl: "https://open.bigmodel.cn/api/anthropic" },
      { id: "coding-intl", name: "Coding Intl", baseUrl: "https://api.z.ai/api/coding/paas/v4", protocol: "openai", anthropicUrl: "https://api.z.ai/api/anthropic" },
      { id: "api", name: "API", baseUrl: "https://open.bigmodel.cn/api/paas/v4", protocol: "openai", anthropicUrl: "https://open.bigmodel.cn/api/anthropic" },
      { id: "api-intl", name: "API Intl", baseUrl: "https://api.z.ai/api/paas/v4", protocol: "openai", anthropicUrl: "https://api.z.ai/api/anthropic" },
    ],
  },
  {
    id: "minimax",
    name: "MiniMax",
    category: "provider",
    editions: [
      { id: "cn", name: "CN", baseUrl: "https://api.minimax.cn/v1", protocol: "openai", anthropicUrl: "https://api.minimax.cn/anthropic" },
      { id: "global", name: "Global", baseUrl: "https://api.minimax.io/v1", protocol: "openai", anthropicUrl: "https://api.minimax.io/anthropic" },
    ],
  },
  {
    id: "meta",
    name: "Meta AI",
    category: "provider",
    note: "Llama 使用 OpenRouter API，需要该服务的密钥。",
    editions: [
      { id: "openrouter", name: "Llama · OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
    ],
  },
  {
    id: "mistral",
    name: "Mistral AI",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.mistral.ai/v1", protocol: "openai" },
    ],
  },
  {
    id: "volcengine",
    name: "Volcengine / 火山引擎",
    category: "provider",
    editions: [
      { id: "coding", name: "Coding", baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3", protocol: "openai", anthropicUrl: "https://ark.cn-beijing.volces.com/api/coding", models: ["ark-code-latest", "doubao-seed-2.0-code", "doubao-seed-2.0-pro", "doubao-seed-2.0-lite", "doubao-seed-2.0-mini", "glm-5.3", "kimi-k2.7-code", "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "minimax-m3", "minimax-m2.7", "kimi-k2.6"] },
      { id: "agent", name: "Agent", baseUrl: "https://ark.cn-beijing.volces.com/api/plan/v3", protocol: "openai", anthropicUrl: "https://ark.cn-beijing.volces.com/api/plan" },
      { id: "byteplus", name: "BytePlus", baseUrl: "https://ark.ap-southeast.bytepluses.com/api/coding/v3", protocol: "openai", anthropicUrl: "https://ark.ap-southeast.bytepluses.com/api/coding", models: ["ark-code-latest", "doubao-seed-2.0-code", "doubao-seed-2.0-pro", "doubao-seed-2.0-lite", "doubao-seed-2.0-mini", "glm-5.3", "kimi-k2.7-code", "deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "minimax-m3", "minimax-m2.7", "kimi-k2.6"] },
    ],
  },
  {
    id: "xiaomi",
    name: "Xiaomi MiMo",
    category: "provider",
    editions: [
      { id: "plan-cn", name: "Plan CN", baseUrl: "https://token-plan-cn.xiaomimimo.com/v1", protocol: "openai", anthropicUrl: "https://token-plan-cn.xiaomimimo.com/anthropic" },
      { id: "plan-sgp", name: "Plan SGP", baseUrl: "https://token-plan-sgp.xiaomimimo.com/v1", protocol: "openai", anthropicUrl: "https://token-plan-sgp.xiaomimimo.com/anthropic" },
      { id: "plan-eu", name: "Plan EU", baseUrl: "https://token-plan-ams.xiaomimimo.com/v1", protocol: "openai", anthropicUrl: "https://token-plan-ams.xiaomimimo.com/anthropic" },
      { id: "api", name: "API", baseUrl: "https://api.xiaomimimo.com/v1", protocol: "openai", anthropicUrl: "https://api.xiaomimimo.com/anthropic" },
    ],
  },
  {
    id: "tencent",
    name: "Tencent / 混元",
    category: "provider",
    editions: [
      { id: "token-plan", name: "Token Plan", baseUrl: "https://api.lkeap.cloud.tencent.com/plan/v3", protocol: "openai", anthropicUrl: "https://api.lkeap.cloud.tencent.com/plan/anthropic" },
      { id: "coding-plan", name: "Coding Plan", baseUrl: "https://api.lkeap.cloud.tencent.com/coding/v3", protocol: "openai", anthropicUrl: "https://api.lkeap.cloud.tencent.com/coding/anthropic" },
      { id: "token-plan-intl", name: "Token Plan Intl", baseUrl: "https://tokenhub-intl.tencentcloudmaas.com/plan/v3", protocol: "openai", anthropicUrl: "https://tokenhub-intl.tencentcloudmaas.com/plan/anthropic" },
    ],
  },
  {
    id: "baidu",
    name: "Baidu / 千帆",
    category: "provider",
    editions: [
      { id: "token-plan", name: "Token Plan", baseUrl: "https://qianfan.baidubce.com/v2/tokenplan/personal", protocol: "openai", anthropicUrl: "https://qianfan.baidubce.com/anthropic/tokenplan/personal", models: ["qianfan-code-latest", "deepseek-v4-pro", "deepseek-v4-flash", "glm-5.2", "glm-5.1", "kimi-k2.6", "ernie-5.1"] },
      { id: "coding-plan", name: "Coding Plan", baseUrl: "https://qianfan.baidubce.com/v2/coding", protocol: "openai", anthropicUrl: "https://qianfan.baidubce.com/anthropic/coding", models: ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "glm-5.3", "glm-5.1", "kimi-k2.6", "ernie-5.1"] },
    ],
  },
  {
    id: "stepfun",
    name: "StepFun",
    category: "provider",
    editions: [
      { id: "cn", name: "CN", baseUrl: "https://api.stepfun.com/step_plan/v1", protocol: "openai", anthropicUrl: "https://api.stepfun.com/step_plan" },
      { id: "global", name: "Global", baseUrl: "https://api.stepfun.ai/step_plan/v1", protocol: "openai", anthropicUrl: "https://api.stepfun.ai/step_plan" },
    ],
  },
  {
    id: "longcat",
    name: "LongCat",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.longcat.chat/openai", protocol: "openai", anthropicUrl: "https://api.longcat.chat/anthropic" },
    ],
  },
  {
    id: "cohere",
    name: "Cohere",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.cohere.ai/compatibility/v1", protocol: "openai" },
    ],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.perplexity.ai", protocol: "openai" },
    ],
  },
  {
    id: "iflytek",
    name: "iFlytek / 讯飞星辰",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://maas-coding-api.cn-huabei-1.xf-yun.com/v2", protocol: "openai", anthropicUrl: "https://maas-coding-api.cn-huabei-1.xf-yun.com/anthropic", models: ["astron-code-latest"] },
    ],
  },
  {
    id: "ant",
    name: "Ant Ling / 蚂蚁",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.ant-ling.com/v1", protocol: "openai", anthropicUrl: "https://api.ant-ling.com/anthropic" },
    ],
  },
  {
    id: "nous",
    name: "Nous Portal",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://inference-api.nousresearch.com/v1", protocol: "openai" },
    ],
  },
  {
    id: "agnes",
    name: "Agnes AI",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://apihub.agnes-ai.com/v1", protocol: "openai", anthropicUrl: "https://apihub.agnes-ai.com" },
    ],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://openrouter.ai/api/v1", protocol: "openai" },
    ],
  },
  {
    id: "groq",
    name: "Groq",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.groq.com/openai/v1", protocol: "openai" },
    ],
  },
  {
    id: "nvidia",
    name: "NVIDIA",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://integrate.api.nvidia.com/v1", protocol: "openai" },
    ],
  },
  {
    id: "together",
    name: "Together AI",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.together.xyz/v1", protocol: "openai" },
    ],
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.fireworks.ai/inference/v1", protocol: "openai" },
    ],
  },
  {
    id: "ollama-cloud",
    name: "Ollama Cloud",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://ollama.com/v1", protocol: "openai", anthropicUrl: "https://ollama.com" },
    ],
  },
  {
    id: "siliconflow",
    name: "SiliconFlow / 硅基流动",
    category: "provider",
    editions: [
      { id: "cn", name: "CN", baseUrl: "https://api.siliconflow.cn/v1", protocol: "openai", anthropicUrl: "https://api.siliconflow.cn" },
      { id: "global", name: "Global", baseUrl: "https://api.siliconflow.com/v1", protocol: "openai", anthropicUrl: "https://api.siliconflow.com" },
    ],
  },
  {
    id: "huawei",
    name: "Huawei / 华为云",
    category: "provider",
    editions: [
      { id: "token-plan", name: "Token Plan", baseUrl: "https://api.modelarts-maas.com/plan/v2", protocol: "openai", anthropicUrl: "https://api.modelarts-maas.com/plan/anthropic", models: ["glm-5.3", "glm-5.1", "kimi-k2.6", "deepseek-v4.1-flash", "deepseek-v4-flash"] },
      { id: "api", name: "API", baseUrl: "https://api.modelarts-maas.com/openai/v1", protocol: "openai", anthropicUrl: "https://api.modelarts-maas.com/anthropic" },
    ],
  },
  {
    id: "opencode",
    name: "OpenCode",
    category: "provider",
    editions: [
      { id: "zen", name: "Zen", baseUrl: "https://opencode.ai/zen/v1", protocol: "openai", anthropicUrl: "https://opencode.ai/zen/v1/messages" },
      { id: "go", name: "Go", baseUrl: "https://opencode.ai/zen/go/v1", protocol: "openai", anthropicUrl: "https://opencode.ai/zen/go/v1/messages" },
    ],
  },
  {
    id: "novita",
    name: "Novita AI",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api.novita.ai/openai/v1", protocol: "openai", anthropicUrl: "https://api.novita.ai/anthropic" },
    ],
  },
  {
    id: "baseten",
    name: "Baseten",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://inference.baseten.co/v1", protocol: "openai", anthropicUrl: "https://inference.baseten.co" },
    ],
  },
  {
    id: "modelscope",
    name: "ModelScope",
    category: "provider",
    editions: [
      { id: "api", name: "API", baseUrl: "https://api-inference.modelscope.cn/v1", protocol: "openai", anthropicUrl: "https://api-inference.modelscope.cn" },
    ],
  },
  {
    id: "ollama",
    name: "Ollama 本地",
    category: "local",
    editions: [
      { id: "local", name: "本机 / Local", baseUrl: "http://localhost:11434/v1" },
    ],
  },
];
