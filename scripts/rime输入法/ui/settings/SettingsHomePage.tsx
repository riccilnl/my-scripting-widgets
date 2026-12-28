import {
  Button,
  List,
  NavigationLink,
  Picker,
  Section,
  Text,
  useEffect,
  useState
} from "scripting";
import {
  readKeyboardSettings,
  writeKeyboardSettings,
  RIME_SCRIPT_VERSION,
  type ChineseLayoutId,
  type KeyboardSettings,
  type SchemePreferences
} from "../../settings/keyboardSettings";
import {
  isKeyboardCompatibleScheme,
  listInstalledRimeSchemes,
  type RimeSchemeDescriptor
} from "../../core/rime/SchemeCatalog";
import {
  effectiveEnabledSchemeIds,
  ensureSchemeEnabled
} from "../../settings/scheme/rimeSchemeManager";
import { RimeSchemeSettingsPage } from "../RimeSchemeSettingsPage";
import { KeyboardSettingsPage } from "./KeyboardSettingsPage";
import { SkinSettingsPage } from "./SkinSettingsPage";
import { FunctionInstructionsPage } from "./FunctionInstructionsPage";
import { ClipboardSettingsPage } from "./ClipboardSettingsPage";
import { CommonPhrasesSettingsPage } from "./CommonPhrasesSettingsPage";
import { WanxiangManagerPage } from "./WanxiangManagerPage";
import { StartupDiagnosticsPage } from "./StartupDiagnosticsPage";
import { deployWanxiangRime } from "../../settings/wanxiang/WanxiangInstall";

function availableFor(
  layout: ChineseLayoutId,
  source: readonly RimeSchemeDescriptor[]
): RimeSchemeDescriptor[] {
  return source.filter((scheme) => scheme.layout === layout && isKeyboardCompatibleScheme(scheme));
}

export function SettingsHomePage() {
  const initial = readKeyboardSettings();
  const [chineseLayout, setChineseLayout] = useState<ChineseLayoutId>(initial.chineseLayout);
  const [schemes, setSchemes] = useState<SchemePreferences>({ ...initial.schemes });
  const [installedSchemes, setInstalledSchemes] = useState<RimeSchemeDescriptor[]>([]);
  const [schemeStatus, setSchemeStatus] = useState("读取可用方案中…");
  const [deploying, setDeploying] = useState(false);
  const [deployStatus, setDeployStatus] = useState("");

  async function deployRime() {
    if (deploying) return;
    setDeploying(true);
    try {
      await deployWanxiangRime(setDeployStatus);
      setDeployStatus("部署完成。重新唤起键盘即可使用。");
    } catch (error) {
      setDeployStatus("部署失败：" + String((error as Error)?.message ?? error));
    } finally {
      setDeploying(false);
    }
  }

  useEffect(() => {
    let disposed = false;
    void (async () => {
      try {
        const installed = (await listInstalledRimeSchemes()).filter(isKeyboardCompatibleScheme);
        const enabledOrder = await effectiveEnabledSchemeIds();
        const current = readKeyboardSettings();
        const resolved: SchemePreferences = { ...current.schemes };

        for (const layout of ["t9", "qwerty"] as const) {
          const options = availableFor(layout, installed);
          if (!options.length) continue;
          if (options.some((item) => item.id === resolved[layout])) continue;
          const enabled = enabledOrder
            .map((id) => options.find((item) => item.id === id) ?? null)
            .find((item): item is RimeSchemeDescriptor => item != null);
          resolved[layout] = enabled?.id ?? options[0].id;
        }

        const changed = resolved.t9 !== current.schemes.t9 || resolved.qwerty !== current.schemes.qwerty;
        if (changed) writeKeyboardSettings({ ...current, schemes: resolved });

        if (disposed) return;
        setInstalledSchemes(installed);
        setSchemes(resolved);
        setSchemeStatus(installed.length ? "" : "Rime/shared 中没有找到当前键盘可用的主输入方案。");
      } catch (error) {
        if (!disposed) setSchemeStatus(`读取方案失败：${String((error as any)?.message ?? error)}`);
      }
    })();
    return () => { disposed = true; };
  }, []);

  function preferredForLayout(layout: ChineseLayoutId): RimeSchemeDescriptor | null {
    const options = availableFor(layout, installedSchemes);
    if (!options.length) return null;
    return options.find((item) => item.id === schemes[layout]) ?? options[0] ?? null;
  }

  async function applyLayoutAndScheme(layout: ChineseLayoutId, schemaId: string) {
    const target = availableFor(layout, installedSchemes).find((item) => item.id === schemaId) ?? null;
    if (!target) {
      setSchemeStatus(layout === "t9" ? "没有找到当前键盘兼容的九键方案。" : "没有找到当前键盘兼容的 26 键方案。");
      return;
    }

    const before = readKeyboardSettings();
    const nextSchemes: SchemePreferences = { ...before.schemes, [layout]: target.id };
    const next: KeyboardSettings = {
      ...before,
      chineseLayout: layout,
      // Signal the keyboard to adopt this layout in Chinese mode on next
      // summon, even if its component/process was never recreated and
      // even if ascii/English mode was persisted.
      pendingChineseLayout: before.chineseLayout !== layout ? layout : before.pendingChineseLayout,
      schemes: nextSchemes
    };
    // Save first and verify by read-back. The layout choice is the user's;
    // enabling the scheme in schema_list is best-effort afterwards and
    // must never roll the saved layout back (that made a settings switch
    // silently not save).
    if (!writeKeyboardSettings(next)) {
      setSchemeStatus("保存输入法设置失败：写入后读回不一致，布局未保存。");
      return;
    }
    setChineseLayout(layout);
    setSchemes(nextSchemes);
    const savedLabel = `已保存：${layout === "t9" ? "九键" : "26 键"} · ${target.name}`;
    setSchemeStatus(savedLabel);

    try {
      const result = await ensureSchemeEnabled(target.id);
      if (result.changed) {
        setSchemeStatus(`${savedLabel}；方案已加入 schema_list，下次唤起键盘会自动部署。`);
      }
    } catch (error) {
      setSchemeStatus(`${savedLabel}；启用方案失败：${String((error as any)?.message ?? error)}`);
    }
  }

  function changeChineseLayout(value: string) {
    const next: ChineseLayoutId = value === "qwerty" ? "qwerty" : "t9";
    const target = preferredForLayout(next);
    if (!target) {
      setSchemeStatus(next === "t9" ? "没有找到当前键盘兼容的九键方案。" : "没有找到当前键盘兼容的 26 键方案。");
      return;
    }
    void applyLayoutAndScheme(next, target.id);
  }

  function changeScheme(value: string) {
    void applyLayoutAndScheme(chineseLayout, value);
  }

  const currentAvailable = availableFor(chineseLayout, installedSchemes);
  const currentSchemeId = currentAvailable.some((item) => item.id === schemes[chineseLayout])
    ? schemes[chineseLayout]
    : currentAvailable[0]?.id ?? "";

  return (
    <List navigationTitle="Rime输入法">
      <Section header={<Text>键盘&方案</Text>}>
        <Picker
          title="中文布局"
          value={chineseLayout}
          onChanged={changeChineseLayout}
          pickerStyle="segmented"
        >
          <Text tag="t9">九键</Text>
          <Text tag="qwerty">26 键</Text>
        </Picker>
        {currentAvailable.length
          ? (
            <Picker title="输入方案" value={currentSchemeId} onChanged={changeScheme}>
              {currentAvailable.map((scheme) => (
                <Text key={scheme.id} tag={scheme.id}>{scheme.name}</Text>
              ))}
            </Picker>
          )
          : <Text foregroundStyle="secondaryLabel">当前布局没有可用方案。</Text>}
        {schemeStatus ? <Text foregroundStyle="secondaryLabel">{schemeStatus}</Text> : null}
        <NavigationLink title="方案下载&更新" destination={<WanxiangManagerPage />} />
        <NavigationLink title="方案设置" destination={<RimeSchemeSettingsPage />} />
        <NavigationLink title="键盘设置" destination={<KeyboardSettingsPage />} />
      </Section>

      <Section header={<Text>键盘皮肤</Text>}>
        <NavigationLink title="皮肤管理" destination={<SkinSettingsPage />} />
      </Section>

      <Section header={<Text>增强功能</Text>}>
        <NavigationLink title="剪贴板" destination={<ClipboardSettingsPage />} />
        <NavigationLink title="常用语" destination={<CommonPhrasesSettingsPage />} />
      </Section>

      <Section header={<Text>其他</Text>} footer={<Text>版本 {RIME_SCRIPT_VERSION} · 已保存布局：{chineseLayout === "t9" ? "九键" : "26 键"}</Text>}>
        <NavigationLink title="功能指令" destination={<FunctionInstructionsPage />} />
        <NavigationLink title="性能诊断" destination={<StartupDiagnosticsPage />} />
        <Button title={deploying ? "正在部署 Rime…" : "部署 Rime"} disabled={deploying}
          action={() => { void deployRime(); }} />
        {deployStatus ? <Text foregroundStyle="secondaryLabel">{deployStatus}</Text> : null}
      </Section>
    </List>
  );
}
