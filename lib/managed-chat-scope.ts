const codeAction = /\b(?:write|create|generate|produce|output|return|implement|develop|code|program|show|give\s+me|provide|draft|run|execute|escrib\w*|crea\w*|gener\w*|redact\w*|devuelv\w*|program\w*|implement\w*|desarroll\w*|muestr\w*|dame|ejecut\w*)\b/;
const codeSubject = /\b(?:python|javascript|typescript|node\s*\.?js|bash|powershell|sql\s+quer(?:y|ies)|consulta[s]?\s+sql|source\s+code|codigo\s+fuente|executable\s+code|codigo\s+ejecutable|script[s]?|programa\s+(?:informatico|ejecutable)|runnable\s+program|shell\s+command|comando\s+de\s+(?:terminal|consola))\b/;

// Deliberately narrow preflight. “Código de partida” and short steering follow-ups are valid budgeting inputs.
export function isExplicitCodeRequest(message: string) {
  const normalized = message.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return (codeAction.test(normalized) && codeSubject.test(normalized)) ||
    /\b(?:write|generate|produce|output|return)\s+(?:some\s+)?code\b|\b(?:escribe|escribeme|genera|devuelve)\s+(?:un\s+poco\s+de\s+)?codigo\b(?!\s+(?:de|del|para la partida)\b)/.test(normalized);
}

const sourceCode = /```|~~~\s*(?:python|py|javascript|js|typescript|ts|bash|sh|sql)\b|(?:^|\n)\s*(?:#!\s*\/|(?:def|function)\s+[\w$]+\s*\(|from\s+[\w.]+\s+import\s+|import\s+[\w{*]+.*\sfrom\s|SELECT\s+.+\s+FROM\s)|\b(?:print|console\.log|System\.out\.println)\s*\(\s*["'`]/i;

export function containsCodeArtifact(value: unknown): boolean {
  if (typeof value === "string") return sourceCode.test(value);
  return value !== null && typeof value === "object" && Object.values(value).some(containsCodeArtifact);
}

export const managedScopeMessage = (locale: "en" | "es") => locale === "es" ?
  "Puedo ayudarte a preparar o revisar presupuestos, pero no a escribir ni ejecutar programas para ti." :
  "I can help prepare or review budgets, but I cannot write or run programs for you.";