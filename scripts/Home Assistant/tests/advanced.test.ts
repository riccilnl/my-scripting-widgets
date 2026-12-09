import {
  flowFields,
  retainedFlowValues,
  freshRule,
  validFlowResult,
  createdRuleMatches,
  flowPayload,
  ruleItem,
  cards,
  validateLayout,
} from "../advanced";

export function recoveryTests() {
  const fields = flowFields([
      { name: "host", type: "string", default: "old" },
      { name: "password", selector: { text: { type: "password" } } },
      { name: "region", selector: { select: { options: ["cn", "us"] } } },
    ]),
    prior = { host: "new", password: "local", region: "invalid" },
    same = retainedFlowValues(fields, prior, true),
    next = retainedFlowValues(fields, prior, false),
    cfg = freshRule("test", [
      { kind: "time", value: "08:00" },
      { kind: "service", entity: "light.test", service: "light.turn_on" },
    ]),
    id = "123",
    after = { ...cfg, id };
  return {
    flowPreserveSameStep: same.host === "new" && same.password === "local",
    flowDiscardInvalidOption: same.region === "",
    flowResetNewStep: next.host === "old" && next.password === "",
    flowInvalidResult:
      !validFlowResult({ type: "form" }) && validFlowResult({ type: "form", flow_id: "123" }),
    ruleFullVerify: createdRuleMatches(after, cfg, id),
    ruleRejectPartial: !createdRuleMatches({ ...after, actions: [] }, cfg, id),
    ruleRejectChangedTrigger: !createdRuleMatches({ ...after, triggers: [] }, cfg, id),
    ruleRejectEnabled: !createdRuleMatches({ ...after, initial_state: true }, cfg, id),
    ruleRejectWrongID: !createdRuleMatches(after, cfg, "124"),
  };
}

export function advancedTests() {
  const fs = flowFields([
    { name: "host", type: "string", required: true },
    { name: "port", type: "integer", default: 8123 },
    { name: "password", selector: { text: { type: "password" } }, default: "secret" },
  ]);
  const v = flowPayload(fs, { host: "ha", port: "8123", password: "x" });
  let rejected = false;
  try {
    flowPayload(fs, { host: "ha", port: "1.5" });
  } catch {
    rejected = true;
  }
  const r = freshRule("test", [
    { kind: "time", value: "08:00" },
    { kind: "service", entity: "light.test", service: "light.turn_on" },
  ]);
  let mismatch = false;
  try {
    ruleItem({ kind: "service", entity: "light.test", service: "switch.turn_on" });
  } catch {
    mismatch = true;
  }
  const c = cards({
    cards: [
      {
        type: "grid",
        cards: [
          { type: "tile", entity: "light.test" },
          { type: "custom:foo", entity: "switch.test" },
        ],
      },
    ],
  });
  let complex = false,
    step = false,
    unknown = false;
  try {
    flowFields([{ name: "x", selector: { text: { multiple: true } } }]);
  } catch {
    complex = true;
  }
  try {
    const fields = flowFields([{ name: "x", selector: { number: { min: 0, max: 10, step: 2 } } }]);
    flowPayload(fields, { x: "3" });
  } catch {
    step = true;
  }
  try {
    ruleItem({ kind: "invalid" as any, entity: "light.test", service: "light.turn_on" });
  } catch {
    unknown = true;
  }
  return {
    complexSelectorReject: complex,
    flowStepReject: step,
    unknownRuleReject: unknown,
    malformedCardsSafe: cards({ sections: {} }).length === 0,
    flowTypes: v.port === 8123 && v.host === "ha",
    secretDefault: fs[2].initial === "",
    flowRejectInteger: rejected,
    ruleDisabled: r.initial_state === false,
    ruleTime: r.triggers[0].at === "08:00:00",
    ruleTarget: mismatch,
    cardNested: c.length === 2 && c[0].ids[0] === "light.test",
    customUnsupported: !c[1].supported,
  };
}

export function extraTests() {
  const n = ruleItem({ kind: "numeric_trigger", entity: "sensor.a", above: "12.5" }),
    d = ruleItem({ kind: "delay", value: "30" }),
    r = ruleItem({ kind: "repeat", count: "3", sequence: [{ kind: "delay", value: "1" }] }),
    b = ruleItem({
      kind: "branch",
      entity: "binary_sensor.a",
      conditionValue: "on",
      sequence: [{ kind: "delay", value: "2" }],
    });
  let reject = false;
  try {
    ruleItem({ kind: "numeric_condition", entity: "sensor.a", above: "10", below: "2" });
  } catch {
    reject = true;
  }
  let invalid = false;
  try {
    validateLayout([{ id: "a", title: "x", entities: ["not-id"] }]);
  } catch {
    invalid = true;
  }
  return {
    numeric: n.above === 12.5 && n.trigger === "numeric_state",
    delay: d.delay.seconds === 30,
    repeat: r.repeat.count === 3,
    branch: b.if[0].state === "on" && b.then.length === 1,
    thresholdReject: reject,
    layoutDedup:
      validateLayout([{ id: "x", title: " Room ", entities: ["light.a", "light.a"] }])[0].entities
        .length === 1,
    layoutReject: invalid,
  };
}
