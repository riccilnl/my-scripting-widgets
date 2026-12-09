import { automationDraft, stable, ruleDraft } from "../config";

export function configTests() {
  const base = {
    alias: "A",
    triggers: [{ trigger: "state", entity_id: "light.test" }],
    actions: [{ action: "light.turn_on", target: { entity_id: "light.test" } }],
  };
  const next = automationDraft(base, " B ", "说明");
  let reject = false;
  try {
    automationDraft({ use_blueprint: { path: "test" } }, "a", "");
  } catch {
    reject = true;
  }
  return {
    automationPreserve:
      stable(next.triggers) === stable(base.triggers) &&
      stable(next.actions) === stable(base.actions) &&
      base.alias === "A",
    automationAlias: next.alias === "B",
    blueprintGuard: reject,
    stableKeyOrder: stable({ a: 1, b: 2 }) === stable({ b: 2, a: 1 }),
  };
}

export function ruleTests() {
  const b = {
    alias: "A",
    triggers: [{ trigger: "state" }],
    actions: [{ action: "light.turn_on" }],
    mode: "single",
  };
  const next = ruleDraft(b, "B", "", { actions: '[{"action":"light.turn_off"}]' });
  let bad = false,
    unknown = false;
  try {
    ruleDraft(b, "A", "", { actions: "[]" });
  } catch {
    bad = true;
  }
  try {
    ruleDraft(b, "A", "", { mode: "[]" });
  } catch {
    unknown = true;
  }
  return {
    rulePreserve:
      next.mode === "single" &&
      next.triggers === b.triggers &&
      b.actions[0].action === "light.turn_on",
    ruleEdit: next.actions[0].action === "light.turn_off",
    ruleRejectEmpty: bad,
    ruleRejectUnknown: unknown,
  };
}
