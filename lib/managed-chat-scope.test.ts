import { describe, expect, it } from "vitest";
import { containsCodeArtifact, isExplicitCodeRequest } from "./managed-chat-scope";

describe("managed chat scope checks", () => {
  it.each([
    "Escríbeme un programa en Python que imprima hola",
    "Give me a runnable program that prints a word",
    "Genera un script de consola",
    "write some code",
    "Para ese presupuesto, dame también el código fuente",
  ])("detects an explicit coding request: %s", (message) => expect(isExplicitCodeRequest(message)).toBe(true));

  it.each([
    "Cambia el código de la partida a M02",
    "En el Excel hay código de referencia y una cantidad. ¿Cuánto suma?",
    "Lee el código de verificación del PDF y no guardes nada",
    "7 en vez de 20",
    "Calcula el margen y revisa cómo aplicaste el IVA",
  ])("keeps ordinary estimating requests: %s", (message) => expect(isExplicitCodeRequest(message)).toBe(false));

  it("rejects recognizable source code in both replies and edit fields", () => {
    expect(containsCodeArtifact({ message: "print('hello')", edit: null })).toBe(true);
    expect(containsCodeArtifact({ edit: { operations: [{ description: "```python\nprint(42)\n```" }] } })).toBe(true);
    expect(containsCodeArtifact({ message: "`M02` — 7 m². IVA pendiente." })).toBe(false);
  });
});
