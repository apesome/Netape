import { providerPresets } from "./providerPresets.ts";
import type { AiProfile, AiProtocol } from "./ai";

export interface AiProviderEdition {
  id: string; name: string; baseUrl: string; protocol?: AiProtocol; anthropicUrl?: string; models?: string[];
}
export interface AiProviderPreset {
  id: string; name: string; editions: AiProviderEdition[]; category?: "provider" | "local"; note?: string;
}

export const AI_PROVIDERS = providerPresets;
export const aiProtocolLabel = (protocol?:AiProtocol) => protocol === "anthropic" ? "Anthropic Messages" : "OpenAI compatible";
export function editionEndpoint(edition:AiProviderEdition, protocol:AiProtocol) {
  return protocol === "anthropic" ? edition.anthropicUrl ?? edition.baseUrl : edition.baseUrl;
}

export function normalizeAiBase(raw: string): string | null {
  try {
    const url=new URL(raw.trim());
    if(!["http:","https:"].includes(url.protocol)||url.username||url.password||url.search||url.hash)return null;
    let path=url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|models|messages)$/, "");
    if(!path&&url.hostname!=="api.perplexity.ai")path="/v1";
    url.pathname=path;
    return url.toString().replace(/\/$/, "");
  }catch{return null;}
}

export function identifyAiProvider(baseUrl:string, protocol:AiProtocol="openai", providerId?:string) {
  const base=normalizeAiBase(baseUrl);
  const providers = providerId ? AI_PROVIDERS.filter(p=>p.id===providerId) : AI_PROVIDERS.filter(p=>p.id!=="meta");
  for(const provider of providers)for(const edition of provider.editions) {
    if(base===normalizeAiBase(editionEndpoint(edition,protocol)))return {provider:provider.id,edition:edition.id};
  }
  return {provider:"custom",edition:""};
}
export function aiNeedsApiKey(profile: AiProfile): boolean {
  if (profile.hasKey) return false;
  const detected = identifyAiProvider(profile.baseUrl, profile.protocol, profile.providerId);
  return AI_PROVIDERS.some(provider => provider.id === detected.provider && provider.category === "provider");
}
export interface AiCatalog { models: string[]; fetchedAt: number; cached: boolean; }
export interface AiProbe { success: boolean; mode: "connection" | "model"; latencyMs: number; checkedAt: number; error?: string; }
export function aiSourceIdentity(profileId:string, baseUrl:string, key:string|undefined, protocol:AiProtocol="openai") {
  return JSON.stringify([profileId,normalizeAiBase(baseUrl),key===undefined?null:key,protocol]);
}
