import { ui } from "./ui-common";
import { SimpleRule, ruleItem, freshRule, createRule } from "./advanced";
import { automationConfig, ruleDraft, saveRuleConfig } from "./config";
import {
  NavigationStack,
  Navigation,
  List,
  Section,
  HStack,
  VStack,
  Spacer,
  Text,
  Image,
  Button,
  TextField,
  Picker,
  useState,
  useEffect,
} from "scripting";
import { Profile, Entity, Snapshot, domain, name, visible } from "./api";
import { uiRuntime, errorText, caption, bad, spin } from "./ui-common";

export function AutomationEditor({
  p,
  s,
  e,
  onDone,
  onAttempt,
}: {
  p: Profile;
  s: Snapshot;
  e: Entity;
  onDone: () => void;
  onAttempt?: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [base, setBase] = useState<any>(null),
    [alias, setAlias] = useState(""),
    [desc, setDesc] = useState(""),
    [rules, setRules] = useState<Record<string, string>>({}),
    [edit, setEdit] = useState(false),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [pendingSave, setPendingSave] = useState(false);
  const ruleKeys = ["triggers", "trigger", "conditions", "condition", "actions", "action"];
  const labels: Record<string, string> = {
    triggers: "触发器",
    trigger: "触发器",
    conditions: "条件",
    condition: "条件",
    actions: "动作",
    action: "动作",
  };
  async function appendRule(k: string) {
    if (!base || base.use_blueprint || busy) return;
    const group = ["triggers", "trigger"].includes(k)
      ? "trigger"
      : ["conditions", "condition"].includes(k)
        ? "condition"
        : "action";
    await Navigation.present({
      element: (
        <RuleBuilder
          s={s}
          initial={{
            kind: group === "trigger" ? "time" : group === "condition" ? "condition" : "service",
          }}
          group={group}
          done={(r) => {
            try {
              const next = JSON.parse(rules[k] || "[]");
              if (!Array.isArray(next)) throw Error("规则必须为数组");
              next.push(ruleItem(r));
              setRules((old) => ({ ...old, [k]: JSON.stringify(next) }));
              setEdit(true);
            } catch (x) {
              setErr(errorText(x));
            }
          }}
        />
      ),
    });
  }
  async function read() {
    setBusy(true);
    setErr("");
    try {
      const r = await automationConfig(p, e);
      setBase(r.data);
      setAlias(String(r.data.alias || ""));
      setDesc(String(r.data.description || ""));
      setRules(
        Object.fromEntries(
          ruleKeys
            .filter((k) => Array.isArray(r.data[k]))
            .map((k) => [k, JSON.stringify(r.data[k])]),
        ),
      );
      setEdit(false);
      setPendingSave(false);
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    read();
  }, []);
  async function saveRule() {
    if (!base || busy || uiRuntime.operation || pendingSave) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const next = ruleDraft(base, alias, desc, rules);
      if (
        !(await Dialog.confirm({
          title: "保存自动化",
          message:
            "将保存名称、描述与已编辑的规则。可能改变真实设备行为，HA 可能重新加载自动化。请检查规则后继续。",
        }))
      )
        return;
      setPendingSave(true);
      onAttempt?.();
      await saveRuleConfig(p, e, base, next);
      onDone();
      dismiss();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="自动化配置"
        toolbar={{
          topBarLeading: [<Button title="返回" disabled={busy} action={() => dismiss()} />],
          topBarTrailing: [
            <Button
              title="保存"
              disabled={busy || pendingSave || !base || !!base?.use_blueprint || !alias.trim()}
              action={saveRule}
            />,
          ],
        }}
      >
        <Section>
          {busy ? spin() : null}
          {err ? bad(err) : null}
          {pendingSave ? caption("已尝试提交，必须重新读取后才能再次保存。") : null}
          <Button
            title="重新读取"
            disabled={busy}
            action={async () => {
              const dirty =
                !!base &&
                (alias !== String(base.alias || "") ||
                  desc !== String(base.description || "") ||
                  Object.entries(rules).some(([k, v]) => v !== JSON.stringify(base[k])));
              if (
                !dirty ||
                pendingSave ||
                (await Dialog.confirm({ title: "重新读取", message: "放弃未保存的编辑？" }))
              )
                await read();
            }}
          />
        </Section>
        {base ? (
          <>
            <Section title="基本信息">
              <TextField
                title="名称"
                value={alias}
                onChanged={setAlias}
                disabled={busy || !!base.use_blueprint}
              />
              <TextField
                title="描述"
                value={desc}
                onChanged={setDesc}
                disabled={busy || !!base.use_blueprint}
              />
              {base.use_blueprint ? (
                caption("蓝图自动化仅支持查看")
              ) : (
                <Button
                  title={edit ? "收起规则编辑" : "编辑规则 JSON"}
                  disabled={busy}
                  action={() => setEdit(!edit)}
                />
              )}
            </Section>
            {ruleKeys
              .filter((k) => base[k] !== undefined)
              .map((k) => (
                <Section key={k} title={labels[k]}>
                  {edit && !base.use_blueprint && rules[k] !== undefined ? (
                    <>
                      <TextField
                        title="JSON 数组"
                        value={rules[k]}
                        onChanged={(v: string) => setRules((old) => ({ ...old, [k]: v }))}
                        disabled={busy}
                      />
                      <Button title="可视化添加规则" disabled={busy} action={() => appendRule(k)} />
                      {caption("支持修改对象数组；请保留 HA 原生字段格式。")}
                    </>
                  ) : (
                    <Text font="caption">{JSON.stringify(base[k], null, 2)}</Text>
                  )}
                </Section>
              ))}
            {base.use_blueprint ? (
              <Section title="蓝图">
                <Text font="caption">{JSON.stringify(base.use_blueprint, null, 2)}</Text>
              </Section>
            ) : null}
          </>
        ) : null}
      </List>
    </NavigationStack>
  );
}

export function RuleBuilder({
  s,
  initial,
  done,
  group,
  depth = 0,
}: {
  s: Snapshot;
  initial: SimpleRule;
  done: (r: SimpleRule) => void;
  group?: "trigger" | "condition" | "action";
  depth?: number;
}) {
  const dismiss = Navigation.useDismiss(),
    [r, setR] = useState<SimpleRule>(initial),
    [query, setQuery] = useState(""),
    [err, setErr] = useState("");
  const k = r.kind,
    update = (x: Partial<SimpleRule>) => setR((old) => ({ ...old, ...x }));
  const needsEntity = !["time", "delay", "repeat"].includes(k),
    numeric = ["numeric_trigger", "numeric_condition"].includes(k);
  const list = s.states.filter(
    (e) =>
      visible(s, e) &&
      [name(e), e.entity_id].some((v) => v.toLowerCase().includes(query.toLowerCase())) &&
      (k !== "service" ||
        (["light", "switch", "fan", "input_boolean", "humidifier"].includes(domain(e)) &&
          ["turn_on", "turn_off"].some((v) => !!s.services[domain(e)]?.[v]))) &&
      (!numeric || (e.state.trim() !== "" && Number.isFinite(Number(e.state)))),
  );
  const target = s.states.find((e) => e.entity_id === r.entity);
  const services = target
    ? ["turn_on", "turn_off"]
        .filter((x) => !!s.services[domain(target)]?.[x])
        .map((x) => domain(target) + "." + x)
    : [];
  const allowed =
    group === "trigger"
      ? ["state", "time", "numeric_trigger"]
      : group === "condition"
        ? ["condition", "numeric_condition"]
        : group === "action"
          ? ["service", "delay", ...(depth < 3 ? ["repeat", "branch"] : [])]
          : [
              "state",
              "time",
              "numeric_trigger",
              "condition",
              "numeric_condition",
              "service",
              "delay",
              "repeat",
              "branch",
            ];
  const labels: Record<string, string> = {
    state: "状态触发",
    time: "定时触发",
    numeric_trigger: "数值触发",
    condition: "状态条件",
    numeric_condition: "数值条件",
    service: "设备开关动作",
    delay: "延时",
    repeat: "重复动作",
    branch: "条件分支",
  };
  async function child(field: "sequence" | "otherwise", i: number) {
    const seq = r[field] || [];
    await Navigation.present({
      element: (
        <RuleBuilder
          s={s}
          initial={i < 0 ? { kind: "delay" } : seq[i]}
          group="action"
          depth={depth + 1}
          done={(x) =>
            setR((old) => ({
              ...old,
              [field]:
                i < 0
                  ? [...(old[field] || []), x]
                  : (old[field] || []).map((y, n) => (n === i ? x : y)),
            }))
          }
        />
      ),
    });
  }
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="规则项目"
        toolbar={{
          topBarLeading: [<Button title="取消" action={() => dismiss()} />],
          topBarTrailing: [
            <Button
              title="确定"
              action={() => {
                try {
                  if (!allowed.includes(k)) throw Error("类型不匹配");
                  if (k === "service" && !services.includes(r.service || ""))
                    throw Error("请选择设备支持的服务");
                  if (needsEntity && !target) throw Error("请选择实际实体");
                  ruleItem(r);
                  done(r);
                  dismiss();
                } catch (x) {
                  setErr(errorText(x));
                }
              }}
            />,
          ],
        }}
      >
        <Section>
          <Picker
            title="类型"
            value={k}
            onChanged={(v: string) => setR({ kind: v as SimpleRule["kind"] })}
          >
            {allowed.map((x) => (
              <Text key={x} tag={x}>
                {labels[x]}
              </Text>
            ))}
          </Picker>
          {needsEntity ? (
            <>
              <TextField title="搜索实体" value={query} onChanged={setQuery} />
              <Picker
                title="目标实体"
                value={r.entity || ""}
                onChanged={(v: string) => update({ entity: v, service: "" })}
              >
                <Text tag="">请选择</Text>
                {target && !list.includes(target) ? (
                  <Text tag={target.entity_id}>{name(target)}</Text>
                ) : null}
                {list.map((e) => (
                  <Text key={e.entity_id} tag={e.entity_id}>
                    {name(e) + " · " + e.entity_id}
                  </Text>
                ))}
              </Picker>
            </>
          ) : null}
          {k === "time" ? (
            <TextField
              title="时间 HH:mm"
              value={r.value || ""}
              onChanged={(v: string) => update({ value: v })}
            />
          ) : k === "delay" ? (
            <TextField
              title="延时秒数"
              value={r.value || ""}
              onChanged={(v: string) => update({ value: v })}
            />
          ) : k === "repeat" ? (
            <TextField
              title="重复次数（1–20）"
              value={r.count || ""}
              onChanged={(v: string) => update({ count: v })}
            />
          ) : k === "branch" ? (
            <TextField
              title="条件状态"
              value={r.conditionValue || ""}
              onChanged={(v: string) => update({ conditionValue: v })}
            />
          ) : numeric ? (
            <>
              <TextField
                title="高于（可留空）"
                value={r.above || ""}
                onChanged={(v: string) => update({ above: v })}
              />
              <TextField
                title="低于（可留空）"
                value={r.below || ""}
                onChanged={(v: string) => update({ below: v })}
              />
            </>
          ) : k === "service" ? (
            <Picker
              title="动作"
              value={r.service || ""}
              onChanged={(v: string) => update({ service: v })}
            >
              <Text tag="">请选择</Text>
              {services.map((x) => (
                <Text key={x} tag={x}>
                  {x.endsWith("turn_on") ? "开启" : "关闭"}
                </Text>
              ))}
            </Picker>
          ) : (
            <TextField
              title="目标状态（HA 原始值）"
              value={r.value || ""}
              onChanged={(v: string) => update({ value: v })}
            />
          )}
          {err ? bad(err) : null}
        </Section>
        {["repeat", "branch"].includes(k)
          ? (k === "branch" ? ["sequence", "otherwise"] : ["sequence"]).map((field) => (
              <Section key={field} title={field === "otherwise" ? "否则执行" : "执行动作"}>
                {(r[field as "sequence" | "otherwise"] || []).map((x, i) => (
                  <HStack key={i}>
                    <Button
                      buttonStyle="borderless"
                      action={() => child(field as "sequence" | "otherwise", i)}
                    >
                      <VStack alignment="leading">
                        <Text>{labels[x.kind]}</Text>
                        {caption(x.service || x.value || x.entity || "")}
                      </VStack>
                    </Button>
                    <Spacer />
                    <Button
                      buttonStyle="borderless"
                      action={() =>
                        setR((old) => ({
                          ...old,
                          [field]: (old[field as "sequence" | "otherwise"] || []).filter(
                            (_, n) => n !== i,
                          ),
                        }))
                      }
                    >
                      <Image systemName="minus.circle" foregroundStyle={ui.danger} />
                    </Button>
                  </HStack>
                ))}
                <Button
                  title="添加动作"
                  action={() => child(field as "sequence" | "otherwise", -1)}
                />
              </Section>
            ))
          : null}
      </List>
    </NavigationStack>
  );
}

export function NewAutomation({
  p,
  s,
  done,
  onAttempt,
}: {
  p: Profile;
  s: Snapshot;
  done: () => void;
  onAttempt?: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [alias, setAlias] = useState(""),
    [items, setItems] = useState<SimpleRule[]>([]),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [submitted, setSubmitted] = useState(false);
  async function edit(i: number) {
    await Navigation.present({
      element: (
        <RuleBuilder
          s={s}
          initial={i < 0 ? { kind: "time" } : items[i]}
          done={(r) =>
            setItems((old) => (i < 0 ? [...old, r] : old.map((x, n) => (i === n ? r : x))))
          }
        />
      ),
    });
  }
  async function commit() {
    if (uiRuntime.operation || busy || submitted) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const cfg = freshRule(alias, items);
      if (
        !(await Dialog.confirm({
          title: "新建自动化",
          message: "规则将写入 HA，初始状态为禁用。创建后请先核对，再手动启用。",
        }))
      )
        return;
      setSubmitted(true);
      onAttempt?.();
      await createRule(p, cfg);
      done();
      dismiss();
    } catch (x) {
      setErr(errorText(x) + " · 若请求已提交，请先检查服务器，勿重复创建。");
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="新建自动化"
        toolbar={{
          topBarLeading: [<Button title="取消" disabled={busy} action={() => dismiss()} />],
          topBarTrailing: [
            <Button title="创建" disabled={busy || submitted || !alias.trim()} action={commit} />,
          ],
        }}
      >
        <Section title="基本信息">
          <TextField title="名称" value={alias} onChanged={setAlias} disabled={busy} />
          {caption("初始状态禁用 · 单次运行模式；重启后也按此初始配置")}
          {err ? bad(err) : null}
          {busy ? spin() : null}
        </Section>
        <Section title="触发器、条件与动作">
          {items.map((r, i) => (
            <HStack key={i}>
              <Button buttonStyle="borderless" disabled={busy} action={() => edit(i)}>
                <VStack alignment="leading" spacing={5}>
                  <Text foregroundStyle={ui.ink}>
                    {
                      (
                        {
                          time: "定时",
                          state: "状态触发",
                          numeric_trigger: "数值触发",
                          condition: "状态条件",
                          numeric_condition: "数值条件",
                          service: "设备动作",
                          delay: "延时",
                          repeat: "重复",
                          branch: "条件分支",
                        } as any
                      )[r.kind]
                    }
                  </Text>
                  {caption((r.entity || "") + " " + (r.service || r.value || ""))}
                </VStack>
              </Button>
              <Spacer />
              <Button
                buttonStyle="borderless"
                disabled={busy}
                action={() => setItems((old) => old.filter((_, n) => n !== i))}
              >
                <Image systemName="minus.circle" foregroundStyle={ui.danger} />
              </Button>
            </HStack>
          ))}
          <Button title="添加规则项目" disabled={busy} action={() => edit(-1)} />
        </Section>
      </List>
    </NavigationStack>
  );
}
