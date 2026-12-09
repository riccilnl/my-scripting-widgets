import { preferences, validateLocalLayouts } from "./preferences";
import { daily, displayPrefs } from "./visibility";
import { Profile, Snapshot, Entity, request, favorites } from "./api";
import { listConfig, stable } from "./config";
const validId = (v: any) => typeof v === "string" && /^[a-zA-Z0-9_-]+$/.test(v);
const entityID = (v: any) => typeof v === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(v);
export async function handlers(p: Profile) {
  const r = await request(p, "/config/config_entries/flow_handlers");
  if (!Array.isArray(r)) throw Error("集成目录响应异常");
  return [
    ...new Set(
      r
        .flatMap((x: any) =>
          typeof x === "string" ? [x] : typeof x?.domain === "string" ? [x.domain] : [],
        )
        .filter(validId),
    ),
  ].sort() as string[];
}
export type FlowKind = "add" | "options";
const flowPath = (kind: FlowKind) =>
  "/config/config_entries/" + (kind === "options" ? "options/" : "") + "flow";
export async function startFlow(p: Profile, kind: FlowKind, handler: string) {
  if (!validId(handler)) throw Error("配置目标无效");
  return request(p, flowPath(kind), "POST", { handler });
}
export async function stepFlow(p: Profile, kind: FlowKind, id: string, data: any) {
  if (!validId(id)) throw Error("配置流程 ID 无效");
  return request(p, flowPath(kind) + "/" + encodeURIComponent(id), "POST", data);
}
export async function readFlow(p: Profile, kind: FlowKind, id: string) {
  if (!validId(id)) throw Error("配置流程 ID 无效");
  return request(p, flowPath(kind) + "/" + encodeURIComponent(id));
}
export function validFlowResult(r: any) {
  return (
    !!r &&
    [
      "form",
      "menu",
      "external",
      "external_done",
      "show_progress",
      "show_progress_done",
      "create_entry",
      "abort",
    ].includes(r.type) &&
    (["create_entry", "abort"].includes(r.type) || validId(r.flow_id))
  );
}
export async function cancelFlow(p: Profile, kind: FlowKind, id: string) {
  if (validId(id)) await request(p, flowPath(kind) + "/" + encodeURIComponent(id), "DELETE");
}
export type FlowField = {
  key: string;
  type: "string" | "number" | "boolean" | "select";
  required: boolean;
  secret: boolean;
  options: string[];
  initial: string;
  min?: number;
  max?: number;
  integer?: boolean;
  step?: number;
};
export function flowFields(schema: any): FlowField[] {
  if (!Array.isArray(schema) || schema.length > 100) throw Error("不支持该配置表单");
  if (new Set(schema.map((x) => x?.name)).size !== schema.length) throw Error("表单字段重复");
  return schema.map((f) => {
    if (
      !f ||
      typeof f.name !== "string" ||
      !f.name ||
      ["__proto__", "constructor", "prototype"].includes(f.name)
    )
      throw Error("字段不受支持");
    let type = f.type,
      options: any[] = [];
    const sel = f.selector;
    if (sel) {
      const keys = Object.keys(sel);
      if (keys.length !== 1) throw Error("复杂选择器需使用 HA 原生界面");
      if (
        Object.prototype.hasOwnProperty.call(sel, "text") &&
        sel.text &&
        typeof sel.text === "object" &&
        !sel.text.multiple &&
        !sel.text.multiline
      )
        type = "string";
      else if (
        sel.number &&
        typeof sel.number === "object" &&
        Number.isFinite(sel.number.min ?? 0) &&
        Number.isFinite(sel.number.max ?? 0)
      )
        type = "float";
      else if (sel.boolean !== undefined) type = "boolean";
      else if (sel.select && !sel.select.multiple && !sel.select.custom_value) {
        type = "select";
        options = sel.select.options || [];
      } else throw Error("此选择器需使用 HA 原生界面");
    } else if (type === "select") options = f.options || [];
    if (!["string", "integer", "float", "boolean", "select"].includes(type))
      throw Error("此表单字段类型需使用 HA 原生界面");
    if (type === "select") {
      options = options.map((x) => (typeof x === "string" ? x : x?.value));
      if (!options.length || options.some((x) => typeof x !== "string"))
        throw Error("复杂选项需使用 HA 原生界面");
    }
    const def = f.default ?? f.suggested_value ?? f.description?.suggested_value;
    const secret =
      (!!sel?.text && sel.text.type === "password") ||
      /password|token|secret|api.?key/i.test(f.name);
    return {
      key: f.name,
      type: type === "integer" || type === "float" ? "number" : type,
      required: !!f.required,
      secret,
      options,
      initial: secret
        ? ""
        : typeof def === "string" || typeof def === "boolean" || typeof def === "number"
          ? String(def)
          : "",
      min: sel?.number?.min ?? f.valueMin,
      max: sel?.number?.max ?? f.valueMax,
      integer: type === "integer",
      step: typeof sel?.number?.step === "number" ? sel.number.step : undefined,
    };
  });
}
export function retainedFlowValues(
  fields: FlowField[],
  prior: Record<string, string>,
  sameStep: boolean,
) {
  return Object.fromEntries(
    fields.map((f) => {
      const previous = Object.prototype.hasOwnProperty.call(prior, f.key)
          ? prior[f.key]
          : undefined,
        valid =
          typeof previous === "string" &&
          (f.type !== "select" || f.options.includes(previous)) &&
          (f.type !== "boolean" || ["true", "false"].includes(previous));
      return [f.key, sameStep && valid ? previous : f.initial];
    }),
  );
}
export function flowPayload(fields: FlowField[], values: Record<string, string>) {
  const entries: [string, any][] = [];
  for (const f of fields) {
    const v = values[f.key] ?? "";
    if (v === "") {
      if (f.required) throw Error("请填写 " + f.key);
      continue;
    }
    let value: any = v;
    if (f.type === "boolean") {
      if (!["true", "false"].includes(v)) throw Error("无效布尔值");
      value = v === "true";
    }
    if (f.type === "number") {
      if (!v.trim()) throw Error("无效数值 " + f.key);
      value = Number(v);
      if (
        !Number.isFinite(value) ||
        ((f as any).integer && !Number.isInteger(value)) ||
        (typeof f.min === "number" && value < f.min) ||
        (typeof f.max === "number" && value > f.max)
      )
        throw Error("无效数值 " + f.key);
    }
    if (
      f.type === "number" &&
      typeof f.step === "number" &&
      f.step > 0 &&
      typeof f.min === "number" &&
      Math.abs((value - f.min) / f.step - Math.round((value - f.min) / f.step)) > 1e-6
    )
      throw Error("数值不符合步长 " + f.key);
    if (f.type === "select" && !f.options.includes(v)) throw Error("无效选项 " + f.key);
    entries.push([f.key, value]);
  }
  return Object.fromEntries(entries);
}
export async function removeIntegration(p: Profile, baseline: any) {
  const id = baseline?.entry_id;
  if (!validId(id)) throw Error("无效集成 ID");
  const latest = (await listConfig(p, "integrations")).find((x) => x.entry_id === id);
  if (!latest || latest.domain !== baseline.domain || latest.title !== baseline.title)
    throw Error("集成状态已变化，请重新读取");
  await request(p, "/config/config_entries/entry/" + encodeURIComponent(id), "DELETE");
  if ((await listConfig(p, "integrations")).some((x) => x.entry_id === id))
    throw Error("删除请求已返回，但未核实");
}
export type SimpleRule = {
  kind:
    | "state"
    | "time"
    | "condition"
    | "service"
    | "numeric_trigger"
    | "numeric_condition"
    | "delay"
    | "repeat"
    | "branch";
  entity?: string;
  value?: string;
  service?: string;
  above?: string;
  below?: string;
  count?: string;
  sequence?: SimpleRule[];
  otherwise?: SimpleRule[];
  conditionValue?: string;
};
export function ruleItem(r: SimpleRule, depth = 0): any {
  if (depth > 4) throw Error("规则嵌套过深");
  if (r.kind === "delay") {
    const n = Number(r.value);
    if (!r.value?.trim() || !Number.isInteger(n) || n < 1 || n > 86400)
      throw Error("延时须为 1 至 86400 秒");
    return { delay: { seconds: n } };
  }
  if (r.kind === "repeat" || r.kind === "branch") {
    const seq = r.sequence || [];
    if (
      !seq.length ||
      seq.length > 30 ||
      seq.some((x) => !["service", "delay", "repeat", "branch"].includes(x.kind))
    )
      throw Error("请选择有效动作序列");
    const sequence = seq.map((x) => ruleItem(x, depth + 1));
    if (r.kind === "repeat") {
      const n = Number(r.count);
      if (!Number.isInteger(n) || n < 1 || n > 20) throw Error("重复次数须为 1 至 20");
      return { repeat: { count: n, sequence } };
    }
    if (!entityID(r.entity) || !r.conditionValue?.trim()) throw Error("请选择分支条件");
    const other = r.otherwise || [];
    if (
      other.length > 30 ||
      other.some((x) => !["service", "delay", "repeat", "branch"].includes(x.kind))
    )
      throw Error("否则动作无效");
    return {
      if: [{ condition: "state", entity_id: r.entity, state: r.conditionValue.trim() }],
      then: sequence,
      ...(other.length ? { else: other.map((x) => ruleItem(x, depth + 1)) } : {}),
    };
  }
  if (r.kind === "numeric_trigger" || r.kind === "numeric_condition") {
    if (!entityID(r.entity)) throw Error("请选择数值实体");
    const limits: any = {};
    for (const k of ["above", "below"] as const) {
      if (r[k]?.trim()) {
        const n = Number(r[k]);
        if (!Number.isFinite(n)) throw Error("阈值无效");
        limits[k] = n;
      }
    }
    if (
      !Object.keys(limits).length ||
      (limits.above !== undefined && limits.below !== undefined && limits.above >= limits.below)
    )
      throw Error("至少提供一个有效阈值，且下限小于上限");
    return {
      ...(r.kind === "numeric_trigger"
        ? { trigger: "numeric_state" }
        : { condition: "numeric_state" }),
      entity_id: r.entity,
      ...limits,
    };
  }
  if (r.kind === "time") {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.value || "")) throw Error("时间必须为 HH:mm");
    return { trigger: "time", at: r.value + ":00" };
  }
  if (!entityID(r.entity)) throw Error("请选择实体");
  if (r.kind === "state" || r.kind === "condition") {
    if (!r.value?.trim()) throw Error("请输入状态");
    return r.kind === "state"
      ? { trigger: "state", entity_id: r.entity, to: r.value.trim() }
      : { condition: "state", entity_id: r.entity, state: r.value.trim() };
  }
  if (
    r.kind !== "service" ||
    !r.service ||
    !/^([a-z0-9_]+)\.(turn_on|turn_off|toggle)$/.test(r.service) ||
    r.service.split(".")[0] !== r.entity!.split(".")[0]
  )
    throw Error("请选择支持的开关服务");
  return { action: r.service, target: { entity_id: r.entity } };
}
export function freshRule(alias: string, items: SimpleRule[]) {
  if (!alias.trim()) throw Error("请输入名称");
  if (
    items.length > 100 ||
    items.some(
      (x) =>
        ![
          "time",
          "state",
          "numeric_trigger",
          "condition",
          "numeric_condition",
          "service",
          "delay",
          "repeat",
          "branch",
        ].includes(x.kind),
    )
  )
    throw Error("规则项目类型或数量无效");
  const triggers = items
      .filter((x) => ["time", "state", "numeric_trigger"].includes(x.kind))
      .map((x) => ruleItem(x)),
    conditions = items
      .filter((x) => ["condition", "numeric_condition"].includes(x.kind))
      .map((x) => ruleItem(x)),
    actions = items
      .filter((x) => ["service", "delay", "repeat", "branch"].includes(x.kind))
      .map((x) => ruleItem(x));
  if (!triggers.length || !actions.length) throw Error("至少需要一个触发器和动作");
  return {
    alias: alias.trim(),
    description: "",
    triggers,
    conditions,
    actions,
    mode: "single",
    initial_state: false,
  };
}
export function createdRuleMatches(after: any, config: any, id: string) {
  if (
    !after ||
    typeof after !== "object" ||
    Array.isArray(after) ||
    String(after.id) !== id ||
    after.initial_state !== false
  )
    return false;
  const fields = [
    "alias",
    "description",
    "triggers",
    "conditions",
    "actions",
    "mode",
    "initial_state",
  ];
  return fields.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(config, k) && stable(after[k]) === stable(config[k]),
  );
}
export async function createRule(p: Profile, config: any) {
  const id = String(Date.now()) + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
  const existing = (await request(p, "/states")) as Entity[];
  if (existing.some((e) => e.attributes?.id === id)) throw Error("自动化 ID 冲突");
  await request(p, "/config/automation/config/" + id, "POST", { ...config, id });
  const after = await request(p, "/config/automation/config/" + id);
  if (!createdRuleMatches(after, config, id))
    throw Error("创建请求已返回，但完整自动化配置未核实（ID " + id + "），请勿重复创建");
  return id;
}
export type CardInfo = { title: string; ids: string[]; supported: boolean };
export function cards(view: any): CardInfo[] {
  const out: CardInfo[] = [];
  let count = 0;
  function walk(c: any, depth: number) {
    if (!c || typeof c !== "object" || depth > 8 || ++count > 500) return;
    const t = String(c.type || "");
    if (["vertical-stack", "horizontal-stack", "grid"].includes(t) && Array.isArray(c.cards)) {
      c.cards.forEach((x: any) => walk(x, depth + 1));
      return;
    }
    const supported = [
      "entities",
      "entity",
      "tile",
      "button",
      "sensor",
      "gauge",
      "light",
      "thermostat",
      "media-control",
      "glance",
    ].includes(t);
    let ids: string[] = supported
      ? [
          c.entity,
          ...(Array.isArray(c.entities)
            ? c.entities.map((x: any) => (typeof x === "string" ? x : x?.entity))
            : []),
        ].filter(entityID)
      : [];
    out.push({
      title: String(c.title || c.name || t || "未知卡片"),
      ids: [...new Set(ids)],
      supported: supported && ids.length > 0,
    });
  }
  for (const c of Array.isArray(view?.cards) ? view.cards : []) walk(c, 0);
  for (const s of Array.isArray(view?.sections) ? view.sections : [])
    for (const c of Array.isArray(s?.cards) ? s.cards : []) walk(c, 0);
  return out;
}
export function localViews(s: Snapshot, p?: Profile) {
  const prefs = p ? displayPrefs(p) : {},
    stars = p ? favorites(p) : [];
  return [
    ...s.areas.map((a) => ({ title: a.name, area: a.area_id })),
    { title: "未分配区域", area: "" },
  ]
    .map((a) => ({
      title: a.title,
      cards: [
        {
          type: "entities",
          title: a.title,
          entities: s.states
            .filter(
              (e) =>
                daily(s, e, prefs, stars) &&
                (s.registry.find((r) => r.entity_id === e.entity_id)?.area_id ||
                  s.devices.find(
                    (d) => d.id === s.registry.find((r) => r.entity_id === e.entity_id)?.device_id,
                  )?.area_id ||
                  "") === a.area,
            )
            .map((e) => e.entity_id),
        },
      ],
    }))
    .filter((v) => v.cards[0].entities.length);
}

export type LocalLayout = { id: string; title: string; entities: string[] };
export function validateLayout(rows: any): LocalLayout[] {
  return validateLocalLayouts(rows);
}
export function layouts(p: Profile): LocalLayout[] {
  try {
    return preferences.read(p.base).layouts;
  } catch {
    return [];
  }
}
export function saveLayouts(p: Profile, rows: LocalLayout[]) {
  preferences.patch(p.base, { layouts: validateLayout(rows) });
}
export function layoutViews(p: Profile) {
  return layouts(p).map((x) => ({
    title: x.title,
    cards: [{ type: "entities", title: x.title, entities: x.entities }],
  }));
}
