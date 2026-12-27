// Interpret only the text typed in this turn, never a document or a model response.
export type ManagedBudgetIntent = { kind: "read" | "create" | "current" | "restore" | "navigate" | "ambiguous" } | { kind: "named"; name: string };

const polite = /^(?:por favor,?\s+|please\s+)/iu;
const createVerb = /^(?:crea(?:me)?|créame|prepara(?:me)?|prepárame|haz(?:me)?|genera(?:me)?|elabora(?:me)?|quiero|necesito|create|make|prepare|build)\s+(?:(?:un|una|a|an)\s+(?:(?:nuevo|nueva|new)\s+)?|(?:nuevo|nueva|new)\s+)(?:presupuesto|budget|estimate|quote)\b/iu;
const navigateVerb = /^(?:abre|abrime|búscame|buscame|muestra(?:me)?|muéstrame|open|show(?:\s+me)?|switch\s+to|cambia\s+al?)\s+(?:(?:el|the)\s+)?(?:presupuesto|budget|estimate|quote)\b/iu;
const restoreVerb = /^(?:(?:restaura|recupera|revierte|restore|revert)\s+|deja\s+.+\s+como\s+(?:estaba|antes)\b)/iu;
const editVerb = /^(?:actualiza|edita|modifica|completa|añade|agrega|cambia|incorpora|ajusta|elimina|quita|sustituye|update|edit|revise|complete|add|change|remove|adjust|replace)\b\s*/iu;
const namedDestination = /^(?:(?:el|the)\s+)?(?:presupuesto|budget|estimate|quote)\s+(?:llamado\s+|named\s+)?(?:«([^»]+)»|“([^”]+)”|"([^"]+)"|#([\p{L}\p{N}][\p{L}\p{N}_.-]*))/iu;
const currentDestination = /^(?:(?:este|this|current|open)\s+(?:presupuesto|budget|estimate|quote)|(?:el\s+)?(?:presupuesto|budget|estimate|quote)\s+(?:actual|abierto))\b/iu;
const budgetMention = /\b(?:presupuestos?|budgets?|estimates?|quotes?)\b/iu;
const unrelatedObject = /^(?:(?:el|la|los|las|mi|mis|the|my)\s+){0,2}(?:(?:datos|settings)\s+(?:de\s+(?:mi\s+|la\s+)?|for\s+(?:my\s+)?)?)?(?:contraseña|password|correo|email|perfil|profile|cuenta|account|permisos|permissions|configuración|settings)\b/iu;
const additionalDestination = /\b(?:y|o|and|or)\s+(?:(?:el|los|otro|the|another)\s+)?(?:presupuestos?|budgets?|estimates?|quotes?)\b/iu;

export function managedBudgetIntent(text: string): ManagedBudgetIntent {
  const request = text.trim().replace(polite, "");
  if (createVerb.test(request)) return { kind: "create" };
  if (navigateVerb.test(request)) return { kind: "navigate" };
  if (restoreVerb.test(request)) return { kind: budgetMention.test(request) ? "ambiguous" : "restore" };
  const verb = editVerb.exec(request);
  if (!verb) return { kind: "read" };
  const destination = request.slice(verb[0].length);
  if (unrelatedObject.test(destination)) return { kind: "read" };
  if (additionalDestination.test(destination)) return { kind: "ambiguous" };
  if (currentDestination.test(destination)) return { kind: "current" };
  const named = namedDestination.exec(destination);
  if (named) {
    const name = (named[1] ?? named[2] ?? named[3] ?? named[4]).trim();
    const tail = destination.slice(named[0].length);
    // Reject a second budget reference instead of guessing which of the two is the write target.
    return name && name.length <= 200 && !budgetMention.test(tail) ? { kind: "named", name } : { kind: "ambiguous" };
  }
  return { kind: budgetMention.test(destination) ? "ambiguous" : "current" };
}
