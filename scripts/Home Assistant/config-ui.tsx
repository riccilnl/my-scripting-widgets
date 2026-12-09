import { ui } from "./ui-common";
import { journal, PendingRecord } from "./guard";
import {
  handlers,
  startFlow,
  stepFlow,
  readFlow,
  cancelFlow,
  validFlowResult,
  retainedFlowValues,
  flowFields,
  flowPayload,
  FlowKind,
  FlowField,
  removeIntegration,
  cards,
  localViews,
  layouts,
  saveLayouts,
  layoutViews,
  LocalLayout,
} from "./advanced";
import { listConfig, dashboard, integrationAction } from "./config";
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
  SecureField,
  Picker,
  useState,
  useEffect,
} from "scripting";
import { sharedStream, SyncStatus } from "./sync";
import { Profile, Snapshot, name, kind, stateText, visible, favorites, saveFavorites } from "./api";
import { uiRuntime, errorText, caption, bad, spin, Field } from "./ui-common";
import { Detail } from "./device-ui";
export function IntegrationFlow({
  p,
  kind,
  handler,
  done,
  onAttempt,
}: {
  p: Profile;
  kind: FlowKind;
  handler: string;
  done: () => void;
  onAttempt?: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [step, setStep] = useState<any>(null),
    [fields, setFields] = useState<FlowField[]>([]),
    [values, setValues] = useState<Record<string, string>>({}),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [complete, setComplete] = useState(false),
    [unsupported, setUnsupported] = useState(false),
    [uncertain, setUncertain] = useState(
      (() => {
        try {
          return !!journal.flow(p, kind, handler);
        } catch {
          return true;
        }
      })(),
    );
  function apply(r: any, retain = false) {
    if (!validFlowResult(r)) throw Error("流程响应格式异常");
    const same =
      retain && step?.flow_id === r.flow_id && step?.step_id === r.step_id && r.type === "form";
    setStep({
      type: r.type,
      flow_id: r.flow_id,
      step_id: r.step_id,
      reason: r.reason,
      errors: r.errors,
      menu_options: r.menu_options,
    });
    setUnsupported(false);
    setFields([]);
    if (r.type === "form") {
      try {
        const f = flowFields(r.data_schema);
        setFields(f);
        setValues(retainedFlowValues(f, values, same));
      } catch (x) {
        setValues({});
        setUnsupported(true);
        setErr(errorText(x));
      }
    } else {
      setValues({});
      if (r.type === "create_entry") {
        setComplete(true);
        done();
      } else if (r.type === "abort") {
        setComplete(true);
        setErr("HA 结束配置：" + String(r.reason || "未知原因"));
      } else if (r.type !== "menu") {
        setUnsupported(true);
        setErr("此流程需要 HA 原生界面（" + r.type + "）");
      }
    }
  }
  async function submitFlow(send: () => Promise<any>, flowId?: string, retain = false) {
    let record: PendingRecord | undefined;
    try {
      record = journal.beginFlow(p, kind, handler, flowId);
      onAttempt?.();
      const result = await send();
      if (!validFlowResult(result)) throw Error("流程响应格式异常");
      journal.clear(p, record);
      setUncertain(false);
      apply(result, retain);
    } catch (x) {
      setErr(errorText(x));
      try {
        setUncertain(!!journal.flow(p, kind, handler));
      } catch {
        setUncertain(true);
      }
    }
  }
  async function begin() {
    if (uiRuntime.operation || busy || uncertain) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      if (
        !(await Dialog.confirm({
          title: kind === "add" ? "添加集成" : "配置集成",
          message: "开始 HA 配置流程，部分集成可能无需额外表单便创建配置。",
        }))
      )
        return;
      await submitFlow(() => startFlow(p, kind, handler));
    } catch (x) {
      setErr(errorText(x));
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  async function next(menu?: string) {
    if (uiRuntime.operation || busy || uncertain || !step?.flow_id || unsupported) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const body = menu ? { next_step_id: menu } : flowPayload(fields, values);
      await submitFlow(() => stepFlow(p, kind, step.flow_id, body), step.flow_id, true);
    } catch (x) {
      setErr(errorText(x));
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  async function recover() {
    if (uiRuntime.operation || busy) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const r = journal.flow(p, kind, handler);
      if (!r) {
        setUncertain(false);
        return;
      }
      let latest: any = null;
      if (r.flowId) {
        try {
          latest = await readFlow(p, kind, r.flowId);
        } catch (x) {
          if (!/HTTP 404\b/.test(errorText(x))) throw x;
        }
        if (latest) {
          if (
            !validFlowResult(latest) ||
            !["form", "menu", "create_entry", "abort"].includes(latest.type)
          )
            throw Error("原配置仍处于未完成或不支持的阶段，请使用 HA 原生页面核实");
          if (
            !(await Dialog.confirm({
              title: "恢复已有配置",
              message: "已重新读取原流程。请确认 HA 中没有正在执行的重复提交，再恢复该流程。",
            }))
          )
            return;
          journal.clear(p, r);
          setUncertain(false);
          apply(latest, true);
          return;
        }
      }
      const entries = await listConfig(p, "integrations");
      const matches = entries.filter((x) =>
        kind === "add" ? x.domain === handler : x.entry_id === handler,
      );
      if (
        !(await Dialog.confirm({
          title: "核对原配置结果",
          message:
            "HA 中找到 " +
            matches.length +
            " 个匹配条目。请先在 HA 原生界面确认原提交已结束，不存在重复配置；确认后仅解除本机记录，不重新提交。",
        }))
      )
        return;
      journal.clear(p, r);
      setUncertain(false);
      setStep(null);
      setFields([]);
      setValues({});
      setComplete(false);
      onAttempt?.();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  async function close() {
    if (busy || uiRuntime.operation) return;
    if (uncertain) {
      dismiss();
      return;
    }
    if (step?.flow_id && !complete) {
      uiRuntime.operation = true;
      setBusy(true);
      try {
        await cancelFlow(p, kind, step.flow_id);
      } catch (x) {
        setErr("取消失败，请重试；如仍失败，请在 HA 原生界面清理流程。");
        return;
      } finally {
        uiRuntime.operation = false;
        setBusy(false);
      }
    }
    dismiss();
  }
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={kind === "add" ? "添加集成" : "集成配置"}
        toolbar={{
          topBarLeading: [
            <Button
              title={complete ? "完成" : uncertain ? "返回" : "取消"}
              disabled={busy}
              action={close}
            />,
          ],
        }}
      >
        <Section>
          <Text font="headline">{handler}</Text>
          {err ? bad(err) : null}
          {busy ? spin() : null}
          {complete
            ? caption(
                step?.type === "create_entry" ? "HA 已完成配置流程，请返回刷新。" : "配置流程结束",
              )
            : null}
          {uncertain ? (
            <>
              <Text font="footnote" foregroundStyle={ui.warn}>
                上次提交结果未核实。禁止重复提交；请先恢复流程或核对 HA 已安装集成。
              </Text>
              <Button title="核实并恢复" disabled={busy} action={recover} />
            </>
          ) : null}
          {!step && !complete && !uncertain ? (
            <Button title="开始配置" disabled={busy} action={begin} />
          ) : null}
          {step?.errors && Object.keys(step.errors).length
            ? bad(
                Object.entries(step.errors)
                  .map(([k, v]) => k + ": " + String(v))
                  .join("；"),
              )
            : null}
        </Section>
        {step?.type === "form" && !unsupported && !complete && !uncertain ? (
          <Section title={String(step.step_id || "配置")}>
            {fields.map((f) =>
              f.secret ? (
                <SecureField
                  key={f.key}
                  title={f.key}
                  value={values[f.key] || ""}
                  onChanged={(v: string) => setValues((old) => ({ ...old, [f.key]: v }))}
                />
              ) : f.type === "boolean" || f.type === "select" ? (
                <Picker
                  key={f.key}
                  title={f.key}
                  value={values[f.key] || ""}
                  onChanged={(v: string) => setValues((old) => ({ ...old, [f.key]: v }))}
                >
                  <Text tag="">请选择</Text>
                  {(f.type === "boolean" ? ["true", "false"] : f.options).map((x) => (
                    <Text key={x} tag={x}>
                      {x === "true" ? "是" : x === "false" ? "否" : x}
                    </Text>
                  ))}
                </Picker>
              ) : (
                <TextField
                  key={f.key}
                  title={f.key + (f.required ? " *" : "")}
                  value={values[f.key] || ""}
                  onChanged={(v: string) => setValues((old) => ({ ...old, [f.key]: v }))}
                />
              ),
            )}
            <Button title="提交" disabled={busy} action={() => next()} />
          </Section>
        ) : null}
        {!uncertain && step?.type === "menu" && Array.isArray(step.menu_options) ? (
          <Section title="选择配置方式">
            {step.menu_options
              .filter((x: any) => typeof x === "string")
              .map((x: string) => (
                <Button key={x} title={x} disabled={busy} action={() => next(x)} />
              ))}
          </Section>
        ) : null}
      </List>
    </NavigationStack>
  );
}

export function AddIntegration({
  p,
  done,
  onAttempt,
}: {
  p: Profile;
  done: () => void;
  onAttempt?: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [rows, setRows] = useState<string[]>([]),
    [query, setQuery] = useState(""),
    [err, setErr] = useState(""),
    [busy, setBusy] = useState(true);
  useEffect(() => {
    handlers(p)
      .then(setRows)
      .catch((x) => setErr(errorText(x)))
      .finally(() => setBusy(false));
  }, []);
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="添加集成"
        toolbar={{ topBarLeading: [<Button title="返回" action={() => dismiss()} />] }}
      >
        <Section>
          <TextField title="搜索集成标识" value={query} onChanged={setQuery} />
          {busy ? spin() : null}
          {err ? bad(err) : null}
          {caption(rows.length + " 个可配置集成")}
        </Section>
        <Section>
          {rows
            .filter((x) => x.includes(query.toLowerCase()))
            .slice(0, 150)
            .map((x) => (
              <Button
                key={x}
                title={x}
                action={async () => {
                  let changed = false;
                  await Navigation.present({
                    element: (
                      <IntegrationFlow
                        p={p}
                        kind="add"
                        handler={x}
                        onAttempt={onAttempt}
                        done={() => {
                          changed = true;
                          done();
                        }}
                      />
                    ),
                  });
                  if (changed) dismiss();
                }}
              />
            ))}
        </Section>
      </List>
    </NavigationStack>
  );
}

export function DashboardView({
  p,
  s,
  v,
  onChange,
}: {
  p: Profile;
  s: Snapshot;
  v: any;
  onChange: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [states, setStates] = useState(s.states),
    [sync, setSync] = useState<SyncStatus>("connecting"),
    [err, setErr] = useState("");
  useEffect(
    () =>
      sharedStream(
        p,
        (rows) => {
          setStates(rows);
          setErr("");
        },
        setSync,
        setErr,
      ),
    [p],
  );
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={String(v.title || "仪表盘")}
        toolbar={{ topBarLeading: [<Button title="返回" action={() => dismiss()} />] }}
      >
        <Section>
          {caption(sync === "live" ? "实时同步" : "正在同步")}
          {err ? bad(err) : null}
        </Section>
        {cards(v).map((c, i) => (
          <Section key={i} title={c.title}>
            {c.supported
              ? c.ids.map((id) => {
                  const e = states.find((x) => x.entity_id === id);
                  return e ? (
                    <Button
                      key={id}
                      disabled={uiRuntime.operation}
                      action={() =>
                        Navigation.present({
                          element: (
                            <Detail
                              p={p}
                              s={{ ...s, states }}
                              initial={e}
                              fav={favorites(p).includes(id)}
                              toggleFav={() => {
                                const f = favorites(p);
                                saveFavorites(
                                  p,
                                  f.includes(id) ? f.filter((x) => x !== id) : [...f, id],
                                );
                              }}
                              onChange={onChange}
                            />
                          ),
                        })
                      }
                    >
                      <HStack>
                        <Image systemName={kind(e)[1]} foregroundStyle={ui.accent} />
                        <Text foregroundStyle={ui.ink}>{name(e)}</Text>
                        <Spacer />
                        {caption(stateText(e))}
                        <Image systemName="chevron.right" font="caption" />
                      </HStack>
                    </Button>
                  ) : (
                    <Text key={id} font="caption" foregroundStyle={ui.muted}>
                      {id + " · 不可用"}
                    </Text>
                  );
                })
              : caption("此卡片类型不支持原生显示；未执行其自定义动作。")}
          </Section>
        ))}
      </List>
    </NavigationStack>
  );
}

export function LayoutEditor({ p, s, done }: { p: Profile; s: Snapshot; done: () => void }) {
  const dismiss = Navigation.useDismiss(),
    [rows, setRows] = useState<LocalLayout[]>(layouts(p)),
    [selected, setSelected] = useState(""),
    [query, setQuery] = useState(""),
    [err, setErr] = useState("");
  const item = rows.find((x) => x.id === selected),
    update = (f: (x: LocalLayout) => LocalLayout) =>
      setRows((old) => old.map((x) => (x.id === selected ? f(x) : x)));
  const list = s.states
    .filter(
      (e) =>
        visible(s, e) &&
        [name(e), e.entity_id].some((x) => x.toLowerCase().includes(query.toLowerCase())),
    )
    .slice(0, 100);
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={item ? "编辑本机仪表盘" : "本机仪表盘布局"}
        toolbar={{
          topBarLeading: [
            <Button
              title={item ? "返回" : "取消"}
              action={() => (item ? setSelected("") : dismiss())}
            />,
          ],
          topBarTrailing: [
            <Button
              title="保存"
              action={() => {
                try {
                  saveLayouts(p, rows);
                  done();
                  dismiss();
                } catch (x) {
                  setErr(errorText(x));
                }
              }}
            />,
          ],
        }}
      >
        {err ? <Section>{bad(err)}</Section> : null}
        {item ? (
          <>
            <Section>
              <TextField
                title="名称"
                value={item.title}
                onChanged={(v) => update((x) => ({ ...x, title: v }))}
              />
              <TextField title="搜索实体" value={query} onChanged={setQuery} />
              {caption("已选 " + item.entities.length + " 个实体")}
            </Section>
            <Section title="排列顺序">
              {item.entities.map((id, i) => (
                <HStack key={id}>
                  <Text>
                    {name(
                      s.states.find((e) => e.entity_id === id) || {
                        entity_id: id,
                        state: "",
                        attributes: {},
                      },
                    )}
                  </Text>
                  <Spacer />
                  <Button
                    buttonStyle="borderless"
                    disabled={i === 0}
                    action={() =>
                      update((x) => ({
                        ...x,
                        entities: x.entities.map((v, j) =>
                          j === i - 1 ? id : j === i ? x.entities[i - 1] : v,
                        ),
                      }))
                    }
                  >
                    <Image systemName="chevron.up" />
                  </Button>
                  <Button
                    buttonStyle="borderless"
                    disabled={i === item.entities.length - 1}
                    action={() =>
                      update((x) => ({
                        ...x,
                        entities: x.entities.map((v, j) =>
                          j === i + 1 ? id : j === i ? x.entities[i + 1] : v,
                        ),
                      }))
                    }
                  >
                    <Image systemName="chevron.down" />
                  </Button>
                  <Button
                    buttonStyle="borderless"
                    action={() =>
                      update((x) => ({ ...x, entities: x.entities.filter((v) => v !== id) }))
                    }
                  >
                    <Image systemName="minus.circle" foregroundStyle={ui.danger} />
                  </Button>
                </HStack>
              ))}
            </Section>
            <Section title="添加实体">
              {list
                .filter((e) => !item.entities.includes(e.entity_id))
                .map((e) => (
                  <Button
                    key={e.entity_id}
                    action={() => update((x) => ({ ...x, entities: [...x.entities, e.entity_id] }))}
                  >
                    <HStack>
                      <Text>{name(e)}</Text>
                      <Spacer />
                      <Image systemName="plus.circle" foregroundStyle={ui.accent} />
                    </HStack>
                  </Button>
                ))}
            </Section>
          </>
        ) : (
          <>
            <Section>
              {caption("仅保存在当前手机，不修改 HA 服务器仪表盘。")}
              <Button
                title="新建仪表盘"
                action={() => {
                  const id =
                    String(Date.now()) + String(Math.floor(Math.random() * 1000)).padStart(3, "0");
                  setRows((old) => [...old, { id, title: "新仪表盘", entities: [] }]);
                  setSelected(id);
                  setQuery("");
                }}
              />
            </Section>
            <Section>
              {rows.map((x, i) => (
                <HStack key={x.id}>
                  <Button
                    buttonStyle="borderless"
                    action={() => {
                      setSelected(x.id);
                      setQuery("");
                    }}
                  >
                    <VStack alignment="leading">
                      <Text>{x.title}</Text>
                      {caption(x.entities.length + " 个实体")}
                    </VStack>
                  </Button>
                  <Spacer />
                  <Button
                    buttonStyle="borderless"
                    disabled={i === 0}
                    action={() =>
                      setRows((old) =>
                        old.map((v, j) => (j === i - 1 ? x : j === i ? old[i - 1] : v)),
                      )
                    }
                  >
                    <Image systemName="chevron.up" />
                  </Button>
                  <Button
                    buttonStyle="borderless"
                    disabled={i === rows.length - 1}
                    action={() =>
                      setRows((old) =>
                        old.map((v, j) => (j === i + 1 ? x : j === i ? old[i + 1] : v)),
                      )
                    }
                  >
                    <Image systemName="chevron.down" />
                  </Button>
                  <Button
                    buttonStyle="borderless"
                    action={() => setRows((old) => old.filter((v) => v.id !== x.id))}
                  >
                    <Image systemName="minus.circle" foregroundStyle={ui.danger} />
                  </Button>
                </HStack>
              ))}
            </Section>
          </>
        )}
      </List>
    </NavigationStack>
  );
}

export function ConfigList({
  p,
  type,
  s,
  onChange,
}: {
  p: Profile;
  type: "integrations" | "dashboards";
  s: Snapshot;
  onChange: () => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [rows, setRows] = useState<any[]>([]),
    [query, setQuery] = useState(""),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [selected, setSelected] = useState<any>(null),
    [views, setViews] = useState<any[]>([]),
    [note, setNote] = useState("");
  async function manageIntegration(action: "reload" | "enable" | "disable") {
    if (!selected || busy || uiRuntime.operation) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    setNote("");
    try {
      if (
        !(await Dialog.confirm({
          title:
            action === "reload" ? "重新加载集成" : action === "disable" ? "禁用集成" : "启用集成",
          message: "该操作可能中断关联设备和自动化。确认后才执行。",
        }))
      )
        return;
      onChange();
      const r = await integrationAction(p, selected, action);
      setSelected(r.entry);
      setRows((old) => old.map((x) => (x.entry_id === r.entry.entry_id ? r.entry : x)));
      setNote(
        r.requireRestart
          ? "HA 提示需要重启；本脚本不会自动重启。"
          : "操作已返回，已重新读取集成状态。",
      );
    } catch (x) {
      setErr(errorText(x) + " · 请核实实际状态");
    } finally {
      uiRuntime.operation = false;
      setBusy(false);
    }
  }
  async function read() {
    setBusy(true);
    setErr("");
    try {
      const list = await listConfig(p, type);
      setRows(list);
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    read();
  }, []);
  async function open(x: any) {
    setBusy(true);
    setErr("");
    setSelected(x);
    setViews([]);
    setNote("");
    try {
      if (type === "dashboards") {
        const result =
          x.mode === "local"
            ? {
                views: [...layoutViews(p), ...localViews(s, p)],
                note: "本机自动生成，不修改 HA 配置",
              }
            : await dashboard(p, x.url_path || "");
        setViews(result.views);
        setNote(result.note || "");
      }
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const items =
    type === "dashboards"
      ? [
          { title: "本机房间仪表盘", url_path: "", mode: "local" },
          { title: "默认仪表盘", url_path: "", mode: "default" },
          ...rows.filter((r) => r.url_path),
        ]
      : rows;
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={
          selected
            ? String(selected.title || selected.domain)
            : type === "integrations"
              ? "集成"
              : "仪表盘"
        }
        toolbar={{
          topBarLeading: [
            <Button
              title="返回"
              disabled={busy}
              action={() => {
                if (selected) {
                  setSelected(null);
                  setErr("");
                } else dismiss();
              }}
            />,
          ],
        }}
      >
        {busy ? <Section>{spin()}</Section> : null}
        {err ? <Section>{bad(err)}</Section> : null}
        {selected ? (
          <>
            {type === "integrations" ? (
              <Section title="集成信息">
                <Field label="名称" value={selected.title} />
                <Field label="集成" value={selected.domain} />
                <Field label="状态" value={selected.state} />
                <Field label="来源" value={selected.source} />
                <Field label="禁用来源" value={selected.disabled_by} />
                {selected.disabled_by === "user" ? (
                  <Button
                    title="启用集成"
                    disabled={busy}
                    action={() => manageIntegration("enable")}
                  />
                ) : !selected.disabled_by ? (
                  <>
                    <Button
                      title="重新加载"
                      disabled={busy || selected.supports_unload !== true}
                      action={() => manageIntegration("reload")}
                    />
                    <Button
                      title="禁用集成"
                      role="destructive"
                      disabled={busy}
                      action={() => manageIntegration("disable")}
                    />
                  </>
                ) : (
                  caption("由其他来源禁用，不在此修改")
                )}
                {note ? caption(note) : null}
                {!selected.disabled_by && selected.supports_options ? (
                  <Button
                    title="配置选项"
                    disabled={busy}
                    action={async () => {
                      let changed = false;
                      await Navigation.present({
                        element: (
                          <IntegrationFlow
                            p={p}
                            kind="options"
                            handler={selected.entry_id}
                            onAttempt={onChange}
                            done={() => {
                              changed = true;
                              onChange();
                            }}
                          />
                        ),
                      });
                      if (changed) {
                        await read();
                        setSelected(null);
                      }
                    }}
                  />
                ) : null}
                <Button
                  title="卸载集成"
                  role="destructive"
                  disabled={busy}
                  action={async () => {
                    if (uiRuntime.operation || busy) return;
                    uiRuntime.operation = true;
                    setBusy(true);
                    try {
                      if (
                        !(await Dialog.confirm({
                          title: "卸载 " + String(selected.title),
                          message:
                            "将移除集成及关联配置，可能影响设备与自动化。此操作不能简单撤销。",
                        }))
                      )
                        return;
                      onChange();
                      const removedId = selected.entry_id;
                      await removeIntegration(p, selected);
                      setRows((old) => old.filter((x) => x.entry_id !== removedId));
                      setSelected(null);
                    } catch (x) {
                      setErr(errorText(x));
                    } finally {
                      uiRuntime.operation = false;
                      setBusy(false);
                    }
                  }}
                />
              </Section>
            ) : (
              <Section title="仪表盘视图">
                {views.map((v, i) => (
                  <Button
                    key={i}
                    action={() =>
                      Navigation.present({
                        element: <DashboardView p={p} s={s} v={v} onChange={onChange} />,
                      })
                    }
                  >
                    <VStack alignment="leading" spacing={5}>
                      <Text fontWeight="medium">
                        {String(v.title || v.path || "视图 " + (i + 1))}
                      </Text>
                      {caption(
                        "卡片 " +
                          (Array.isArray(v.cards)
                            ? v.cards.length
                            : Array.isArray(v.sections)
                              ? v.sections.reduce(
                                  (n: number, s: any) => n + (s.cards?.length || 0),
                                  0,
                                )
                              : 0),
                      )}
                    </VStack>
                  </Button>
                ))}
                {!busy && !err && !views.length ? caption(note || "无视图") : null}
                {caption("支持常见实体卡片；服务器端布局编辑及自定义卡片尚不支持。")}
              </Section>
            )}
          </>
        ) : (
          <>
            <Section>
              <TextField title="搜索" value={query} onChanged={setQuery} />
              <Button title="刷新" disabled={busy} action={read} />
              {type === "dashboards" ? (
                <Button
                  title="编辑本机仪表盘"
                  disabled={busy}
                  action={() =>
                    Navigation.present({ element: <LayoutEditor p={p} s={s} done={() => {}} /> })
                  }
                />
              ) : null}
              {type === "integrations" ? (
                <Button
                  title="添加集成"
                  disabled={busy}
                  action={async () => {
                    let changed = false;
                    await Navigation.present({
                      element: (
                        <AddIntegration
                          p={p}
                          onAttempt={onChange}
                          done={() => {
                            changed = true;
                            onChange();
                          }}
                        />
                      ),
                    });
                    if (changed) await read();
                  }}
                />
              ) : null}
            </Section>
            <Section>
              {items
                .filter((x) =>
                  [x.title, x.domain, x.url_path].some((v) =>
                    String(v || "")
                      .toLowerCase()
                      .includes(query.toLowerCase()),
                  ),
                )
                .map((x, i) => (
                  <Button
                    key={String(x.entry_id || x.url_path || i)}
                    disabled={busy}
                    action={() => open(x)}
                  >
                    <HStack>
                      <Image
                        systemName={
                          type === "integrations" ? "puzzlepiece.extension" : "rectangle.3.group"
                        }
                        foregroundStyle={ui.accent}
                      />
                      <VStack alignment="leading" spacing={4}>
                        <Text foregroundStyle={ui.ink}>
                          {String(x.title || x.domain || x.url_path || "未命名")}
                        </Text>
                        {caption(String(type === "integrations" ? x.domain || "" : x.mode || ""))}
                      </VStack>
                      <Spacer />
                      {type === "integrations" ? caption(String(x.state || "")) : null}
                      <Image systemName="chevron.right" font="caption" foregroundStyle={ui.muted} />
                    </HStack>
                  </Button>
                ))}
            </Section>
          </>
        )}
      </List>
    </NavigationStack>
  );
}
