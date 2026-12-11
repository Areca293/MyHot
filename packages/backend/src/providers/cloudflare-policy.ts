export const CLOUDFLARE_ROLE = "cloudflare-translation";
const PURPOSES = new Set(["translate_body", "translate_quoted", "translate_copy_en", "translate_copy_zh"]);

export const cloudflareTranslationEnabled = () => process.env.CLOUDFLARE_ENABLED === "true";
export const cloudflareTranslationPurpose = (purpose: string) => PURPOSES.has(purpose);
