import { ui } from "./ui-common";
import { preferences, encodeBackup, decodeBackup, LocalPrefs, activatePreset } from "./preferences";
import { diagnostics } from "./diagnostics";
import { load, unavailable } from "./api";
import { classify, daily, displayPrefs, saveDisplayPrefs, DisplayPrefs } from "./visibility";
import {
  NavigationStack,
  Navigation,
  List,
  Section,
  VStack,
  Text,
  Button,
  TextField,
  SecureField,
  Picker,
  useState,
} from "scripting";
import {
  Profile,
  Snapshot,
  DEFAULT,
  save,
  clear,
  normalize,
  loadStates,
  request,
  name,
  visible,
  favorites,
} from "./api";
import { uiRuntime, errorText, caption, bad, spin, Field } from "./ui-common";

export function Settings({
  initial,
  changed,
}: {
  initial: Profile;
  changed: (p: Profile) => void;
}) {
  const dismiss = Navigation.useDismiss(),
    [base, setBase] = useState(initial.base),
    [token, setToken] = useState(""),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState("");
  async function connect() {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      const b = normalize(base),
        t = token.trim() || (b === initial.base ? initial.token : "");
      if (!t) throw Error("请输入长期访问令牌");
      if (
        b.startsWith("http:") &&
        !(await Dialog.confirm({
          title: "使用 HTTP 连接",
          message: "令牌会以明文在网络上传输，仅建议可信局域网使用。",
        }))
      )
        return;
      const p = { base: b, token: t };
      await Promise.all([loadStates(p), request(p, "/services"), request(p, "/config")]);
      save(p);
      changed(p);
      dismiss();
    } catch (e) {
      setErr(errorText(e));
    } finally {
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
        navigationTitle="连接设置"
        toolbar={{
          topBarLeading: [<Button title="取消" disabled={busy} action={() => dismiss()} />],
          topBarTrailing: [<Button title="连接" disabled={busy} action={connect} />],
        }}
      >
        <Section title="Home Assistant">
          <TextField
            title="服务器地址"
            value={base}
            onChanged={(v: string) => {
              setBase(v);
              setToken("");
            }}
          />
          <SecureField
            title="长期访问令牌"
            value={token}
            onChanged={setToken}
            prompt={initial.token && base === initial.base ? "已保存 · 留空沿用" : "粘贴令牌"}
          />
          {busy ? spin() : null}
          {err ? bad(err) : null}
        </Section>
        <Section title="获取令牌">
          {caption(
            "打开 Home Assistant 网页 → 左下角个人资料 → 安全 → 长期访问令牌 → 创建令牌。令牌仅存于本机钥匙串。管理员账户可使用注册表管理功能，日常控制可使用普通账户。",
          )}
        </Section>
        {initial.token ? (
          <Section>
            <Button
              title="移除本机连接"
              role="destructive"
              disabled={busy}
              action={async () => {
                if (
                  await Dialog.confirm({
                    title: "断开连接",
                    message: "仅清除手机保存的令牌，不改变 HA 服务器。",
                  })
                ) {
                  clear();
                  changed(DEFAULT);
                  dismiss();
                }
              }}
            />
          </Section>
        ) : null}
      </List>
    </NavigationStack>
  );
}

export function DisplayManager({ p, s, done }: { p: Profile; s: Snapshot; done: () => void }) {
  const dismiss = Navigation.useDismiss(),
    [prefs, setPrefs] = useState<DisplayPrefs>(displayPrefs(p)),
    [query, setQuery] = useState(""),
    [filter, setFilter] = useState("excluded"),
    [err, setErr] = useState("");
  const stars = favorites(p);
  const rows = s.states
    .filter(
      (e) =>
        [name(e), e.entity_id].some((x) => x.toLowerCase().includes(query.toLowerCase())) &&
        (filter === "all" ||
          (filter === "excluded" && !daily(s, e, prefs, stars)) ||
          (filter === "visible" && daily(s, e, prefs, stars))),
    )
    .sort((a, b) => name(a).localeCompare(name(b)));
  return (
    <NavigationStack>
      <List
        listStyle="insetGroup"
        scrollContentBackground="hidden"
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle="实体显示管理"
        toolbar={{
          topBarLeading: [<Button title="取消" action={() => dismiss()} />],
          topBarTrailing: [
            <Button
              title="保存"
              action={() => {
                try {
                  saveDisplayPrefs(p, prefs);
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
        <Section>
          <Text font="subheadline" foregroundStyle={ui.muted}>
            仅影响本机显示，不会禁用或删除 HA 实体。自动分类可逐项覆盖。
          </Text>
          <Picker title="筛选" pickerStyle="segmented" value={filter} onChanged={setFilter}>
            <Text tag="excluded">已过滤</Text>
            <Text tag="visible">常用</Text>
            <Text tag="all">全部</Text>
          </Picker>
          <TextField title="搜索实体" value={query} onChanged={setQuery} />
          {caption(rows.length + " 个实体")}
          {err ? bad(err) : null}
          <Button
            title="恢复自动分类"
            action={async () => {
              if (
                await Dialog.confirm({
                  title: "恢复自动分类",
                  message: "清除本机所有手动显示及隐藏偏好？",
                })
              )
                setPrefs({});
            }}
          />
        </Section>
        <Section>
          {rows.map((e) => {
            const c = classify(s, e);
            return (
              <VStack key={e.entity_id} alignment="leading" spacing={5}>
                <Text font="subheadline" fontWeight="medium">
                  {name(e)}
                </Text>
                {caption(
                  !visible(s, e)
                    ? "HA 已隐藏或禁用"
                    : c.reason + " · " + (daily(s, e, prefs, stars) ? "常用" : "已过滤"),
                )}
                <Picker
                  title="本机显示"
                  value={prefs[e.entity_id] || "auto"}
                  disabled={!visible(s, e)}
                  onChanged={(v: string) =>
                    setPrefs((old) => {
                      const n = { ...old };
                      if (v === "auto") delete n[e.entity_id];
                      else if (v === "show" || v === "hide") n[e.entity_id] = v;
                      return n;
                    })
                  }
                >
                  <Text tag="auto">自动</Text>
                  <Text tag="show">始终显示</Text>
                  <Text tag="hide">隐藏</Text>
                </Picker>
              </VStack>
            );
          })}
        </Section>
      </List>
    </NavigationStack>
  );
}

export function BackupPage({ p, done }: { p: Profile; done: () => void }) {
  const dismiss = Navigation.useDismiss();
  return (
    <NavigationStack>
      <BackupContent p={p} done={done} dismiss={dismiss} />
    </NavigationStack>
  );
}
export function BackupContent({
  p,
  done,
  dismiss,
  preview = false,
}: {
  p: Profile;
  done: () => void;
  dismiss: () => void;
  preview?: boolean;
}) {
  const [candidate, setCandidate] = useState<LocalPrefs | null>(null),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [note, setNote] = useState("");
  async function run(fn: () => Promise<void>) {
    if (busy || uiRuntime.operation) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    setNote("");
    try {
      await fn();
    } catch (x) {
      setErr(errorText(x));
    } finally {
      setBusy(false);
      uiRuntime.operation = false;
    }
  }
  return (
    <List
      frame={preview ? { width: 390, height: 844 } : undefined}
      listStyle="insetGroup"
      scrollContentBackground="hidden"
      background={ui.canvas}
      tint={ui.accent}
      navigationTitle="本机配置备份"
      toolbar={{
        topBarLeading: [<Button title="返回" disabled={busy} action={() => dismiss()} />],
      }}
    >
      <Section>
        {caption(
          "备份收藏、实体显示偏好、本机仪表盘与本机设备显示规则。不包含服务器地址、令牌、账号、待核实操作记录或 HA 服务端配置。备份中的实体 ID 和布局名称仍属于家庭数据，请勿公开。",
        )}
        {busy ? spin() : null}
        {err ? bad(err) : null}
        {note ? caption(note) : null}
      </Section>
      <Section title="导出">
        <Button
          title="复制 JSON 备份"
          disabled={busy}
          action={() =>
            run(async () => {
              const data = preferences.read(p.base);
              await copyLocalText(encodeBackup(data));
              setNote("已复制，可粘贴到文件保存；剪贴板有效期 10 分钟。");
            })
          }
        />
      </Section>
      <Section title="恢复">
        <Button
          title="读取剪贴板备份"
          disabled={busy}
          action={() =>
            run(async () => {
              setCandidate(null);
              const raw = await Pasteboard.getString();
              if (!raw) throw Error("剪贴板没有文本");
              setCandidate(decodeBackup(raw));
            })
          }
        />
        {candidate ? (
          <>
            <Field label="收藏" value={candidate.favorites.length} />
            <Field label="显示偏好" value={Object.keys(candidate.display).length} />
            <Field label="本机仪表盘" value={candidate.layouts.length} />
            <Button
              title="恢复此备份"
              disabled={busy}
              action={() =>
                run(async () => {
                  if (
                    !(await Dialog.confirm({
                      title: "覆盖本机显示配置",
                      message:
                        "仅替换当前服务器对应的收藏、显示偏好、本机仪表盘与本机设备显示规则。建议先导出现有配置，不会操作 HA 设备或解除操作保护。",
                    }))
                  )
                    return;
                  try {
                    preferences.replace(p.base, candidate);
                    activatePreset(p.base, true);
                    diagnostics.add("prefs_restore_ok");
                    setCandidate(null);
                    done();
                    setNote("恢复完成。");
                  } catch (x) {
                    diagnostics.add("prefs_restore_error");
                    throw x;
                  }
                })
              }
            />
          </>
        ) : null}
      </Section>
    </List>
  );
}
export function DiagnosticsPage({ p, status }: { p: Profile; status: string }) {
  const dismiss = Navigation.useDismiss();
  return (
    <NavigationStack>
      <DiagnosticsContent p={p} status={status} dismiss={dismiss} />
    </NavigationStack>
  );
}
export function DiagnosticsContent({
  p,
  status,
  dismiss,
  preview = false,
}: {
  p: Profile;
  status: string;
  dismiss: () => void;
  preview?: boolean;
}) {
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [report, setReport] = useState<any>(null),
    [rows, setRows] = useState(diagnostics.read());
  async function check() {
    if (busy || uiRuntime.operation) return;
    uiRuntime.operation = true;
    setBusy(true);
    setErr("");
    try {
      const started = Date.now(),
        s = await load(p),
        registryOK = !s.registryError;
      setReport({
        entities: s.states.length,
        devices: s.devices.length,
        areas: s.areas.length,
        unavailable: s.states.filter(unavailable).length,
        registryOK,
        elapsedMs: Date.now() - started,
      });
    } catch {
      setErr("连接或数据读取失败，请检查令牌、网络和服务器权限。");
    } finally {
      setRows(diagnostics.read());
      setBusy(false);
      uiRuntime.operation = false;
    }
  }
  return (
    <List
      frame={preview ? { width: 390, height: 844 } : undefined}
      listStyle="insetGroup"
      scrollContentBackground="hidden"
      background={ui.canvas}
      tint={ui.accent}
      navigationTitle="故障诊断"
      toolbar={{
        topBarLeading: [<Button title="返回" disabled={busy} action={() => dismiss()} />],
      }}
    >
      <Section title="连接检查">
        <Field label="进入页面时同步模式" value={status} />
        <Button title="运行只读检查" disabled={busy} action={check} />
        {busy ? spin() : null}
        {err ? bad(err) : null}
        {report ? (
          <>
            <Field label="实体" value={report.entities} />
            <Field label="设备" value={report.devices} />
            <Field label="区域" value={report.areas} />
            <Field label="不可用实体" value={report.unavailable} />
            <Field label="注册表" value={report.registryOK ? "正常" : "受限"} />
            <Field label="请求耗时" value={report.elapsedMs + " ms"} />
          </>
        ) : null}
      </Section>
      <Section title="诊断记录">
        {caption(
          "当前运行期间最多 120 条事件，仅记录类别、时间、耗时与 HTTP 状态码，不记录 URL、实体名称、令牌或原始响应。",
        )}
        {rows
          .slice(-30)
          .reverse()
          .map((r, i) => (
            <Field
              key={String(r.at) + ":" + i}
              label={r.code}
              value={
                new Date(r.at).toLocaleTimeString() +
                (r.ms === undefined ? "" : " · " + r.ms + " ms") +
                (r.status ? " · " + r.status : "")
              }
            />
          ))}
        <Button title="刷新记录" disabled={busy} action={() => setRows(diagnostics.read())} />
        <Button
          title="复制脱敏诊断"
          disabled={busy}
          action={async () => {
            try {
              await copyLocalText(
                JSON.stringify({ format: 1, report, events: diagnostics.read() }, null, 2),
              );
            } catch {
              setErr("复制失败");
            }
          }}
        />
        <Button
          title="清空本次诊断记录"
          disabled={busy}
          action={() => {
            diagnostics.clear();
            setRows([]);
          }}
        />
      </Section>
    </List>
  );
}

// The SDK declares Item as Record<UTType, ...> although the native API accepts one UTI per item.
async function copyLocalText(value: string): Promise<void> {
  const item: Partial<Parameters<typeof Pasteboard.setItems>[0][number]> = {
    "public.plain-text": value,
  };
  await Pasteboard.setItems([item as Parameters<typeof Pasteboard.setItems>[0][number]], {
    localOnly: true,
    expirationDate: new Date(Date.now() + 600000),
  });
}
