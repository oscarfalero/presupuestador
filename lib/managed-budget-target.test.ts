import { describe, expect, it } from "vitest";
import { managedBudgetIntent } from "./managed-budget-target";

describe("managed budget target comes from a single typed instruction", () => {
  it.each([
    ["Actualiza el presupuesto «Reforma» con la memoria", "Reforma"],
    ['Edit the estimate "Kitchen" using the attachment', "Kitchen"],
    ["Por favor, actualiza el presupuesto #2026-001 con la memoria", "2026-001"],
  ])("matches explicit named destinations: %s", (request, name) => {
    expect(managedBudgetIntent(request)).toEqual({ kind: "named", name });
  });

  it.each([
    ['Update this budget using the quote "Kitchen" as a reference', "current"],
    ["Cambia Pintar paredes a 18 m²", "current"],
    ["Actualiza el presupuesto Reforma", "ambiguous"],
    ['Actualiza el presupuesto "Cocina" y el presupuesto "Baño"', "ambiguous"],
    ['Lee el presupuesto "Cocina"', "read"],
    ["Prepara el presupuesto de la memoria", "read"],
    ["Crea un presupuesto nuevo a partir de la memoria", "create"],
    ["Prepara un presupuesto para el baño", "create"],
    ["Quiero un presupuesto completo a partir de la memoria", "create"],
    ["Abre el presupuesto Cocina", "navigate"],
    ["Deja Pintar paredes como estaba antes", "restore"],
    ["Restaura este presupuesto", "ambiguous"],
    ["Actualiza mi contraseña", "read"],
  ])("does not infer another destination: %s", (request, kind) => {
    expect(managedBudgetIntent(request)).toEqual({ kind });
  });
});
