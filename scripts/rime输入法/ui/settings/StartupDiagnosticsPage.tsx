import { Button, HStack, List, Section, Text, Toggle, useState, VStack } from "scripting";
import { formatStartupTraceReport } from "./formatStartupTraceReport";
import {
  clearLastStartupTrace,
  isStartupTraceEnabled,
  readLastStartupTrace,
  setStartupTraceEnabled,
  type StartupTraceReport
} from "../../keyboard/runtime/StartupTrace";

import {
  clearT9ProbeReport,
  isT9ProbeEnabled,
  readT9ProbeReport,
  setT9ProbeEnabled,
  type T9ProbeReport
} from "../../keyboard/runtime/T9ProbeDiagnostics";

/** UI exposes last completed startup only; refreshing never accesses Rime. */
export function StartupDiagnosticsPage() {
  const [enabled, setEnabled] = useState(() => isStartupTraceEnabled());
  const [report, setReport] = useState<StartupTraceReport | null>(() => readLastStartupTrace());
  const [notice, setNotice] = useState("");
  const [probeEnabled, setProbeEnabled] = useState(() => isT9ProbeEnabled());
  const [probeReport, setProbeReport] = useState<T9ProbeReport | null>(() => readT9ProbeReport());
  const [probeNotice, setProbeNotice] = useState("");

  function toggle(enabledNext: boolean) {
    if (!setStartupTraceEnabled(enabledNext)) {
      setNotice("无法保存诊断开关，请检查 Scripting 共享存储。");
      return;
    }
    setEnabled(enabledNext);
    setNotice(enabledNext ? "已开启；重新唤起输入法后返回本页刷新记录。" : "已关闭；不再记录后续启动。");
  }

  function refresh() {
    setReport(readLastStartupTrace());
    setEnabled(isStartupTraceEnabled());
    setNotice("");
  }

  async function copyLatestReport() {
    const latest = readLastStartupTrace();
    if (!latest) {
      setReport(null);
      setNotice("没有可复制的启动记录；请先开启诊断并唤起键盘。");
      return;
    }
    setReport(latest);
    try {
      await Pasteboard.setString(formatStartupTraceReport(latest));
      setNotice("完整诊断报告已复制，直接粘贴到 ChatGPT 对话即可。");
    } catch {
      setNotice("复制失败，请检查 Scripting 剪贴板权限后重试。");
    }
  }

  function clear() {
    if (!clearLastStartupTrace()) {
      setNotice("清除记录失败。");
      return;
    }
    setReport(null);
    setNotice("已清除最近一次启动记录。");
  }

  function toggleProbe(value: boolean) {
    if (!setT9ProbeEnabled(value)) {
      setProbeNotice("无法保存输入诊断开关。");
      return;
    }
    setProbeEnabled(value);
    setProbeNotice(value ? "已开启，重新唤起键盘并正常输入后刷新记录。" : "已关闭，下次唤起键盘将停止记录。");
  }

  function refreshProbe() {
    setProbeReport(readT9ProbeReport());
    setProbeEnabled(isT9ProbeEnabled());
    setProbeNotice("");
  }

  function clearProbe() {
    if (!clearT9ProbeReport()) {
      setProbeNotice("清除失败。");
      return;
    }
    setProbeReport(null);
    setProbeNotice("已清除。");
  }

  async function copyProbe() {
    const latest = readT9ProbeReport();
    if (!latest) {
      setProbeNotice("暂无输入耗时记录。");
      return;
    }
    setProbeReport(latest);
    try {
      // Fixed aggregate fields only; no keys, input, pinyin or candidates.
      await Pasteboard.setString(JSON.stringify(latest, null, 2));
      setProbeNotice("输入性能汇总已复制。");
    } catch { setProbeNotice("复制失败。"); }
  }

  return (
    <List navigationTitle="启动性能诊断" navigationBarTitleDisplayMode="inline" onAppear={() => { refresh(); refreshProbe(); }}>
      <Section
        header={<Text>启动记录</Text>}
        footer={<Text>诊断默认关闭。仅记录一次启动的阶段时间、布局和成功/取消/失败状态，不保存输入文本、候选内容或文件路径；开启后，每次启动最多写入一条记录。点击“一键复制完整诊断报告”，即可粘贴到 ChatGPT。诊断本身可能增加少量开销。</Text>}
      >
        <Toggle title="启用启动诊断" value={enabled} onChanged={toggle} />
        <Button title="刷新上次启动记录" action={refresh} />
        <Button title="一键复制完整诊断报告" systemImage="doc.on.doc" action={() => { void copyLatestReport(); }} />
        {notice ? <Text foregroundStyle="secondaryLabel">{notice}</Text> : null}
      </Section>
      {report
        ? (
          <Section header={<Text>最近一次启动</Text>}>
            <Text>{`状态：${report.outcome === "ready" ? "可输入" : report.outcome === "cancelled" ? "提前关闭" : "初始化失败"}`}</Text>
            <Text>{`布局：${report.layout === "t9" ? "九键" : "26 键"}`}</Text>
            <Text>{`记录时间：${new Date(report.recordedAt).toLocaleString()}`}</Text>
            <Text>{`已测得的启动阶段耗时：${report.marks.at(-1)?.elapsedMs ?? 0} ms`}</Text>
            {report.marks.map((event, index) => (
              <HStack key={`startup-mark-${index}`} spacing={8}>
                <VStack alignment="leading" spacing={2}>
                  <Text>{event.phase}</Text>
                  <Text foregroundStyle="secondaryLabel">{`累计 ${event.elapsedMs} ms`}</Text>
                </VStack>
                <Text>
                  {`+${Math.max(0, Math.round((event.elapsedMs - (report.marks[index - 1]?.elapsedMs ?? 0)) * 10) / 10)} ms`}
                </Text>
              </HStack>
            ))}
          </Section>
        )
        : <Section><Text foregroundStyle="secondaryLabel">还没有启动记录；请先开启诊断、唤起键盘，再回到此处刷新。</Text></Section>}
      {report ? <Section><Button title="清除上次记录" role="destructive" action={clear} /></Section> : null}
      <Section
        header={<Text>输入性能</Text>}
        footer={<Text>默认关闭。26 键和九键均记录匿名分段耗时，仅保存聚合统计，不记录输入、键位、手指 ID，也不联网。首个完成采样即保存，其后约每半秒和退出时补存。P50/P95 为分桶上限，宿主调用返回不是实际屏幕上屏。</Text>}
      >
        <Toggle title="启用输入耗时诊断" value={probeEnabled} onChanged={toggleProbe} />
        <Button title="刷新输入性能记录" action={refreshProbe} />
        <Button title="复制输入性能数据" systemImage="doc.on.doc" action={() => { void copyProbe(); }} />
        {probeNotice ? <Text foregroundStyle="secondaryLabel">{probeNotice}</Text> : null}
        {probeReport
          ? (
            <VStack alignment="leading">
              <Text>{ "探测次数：" + probeReport.count }</Text>
              <Text>{ "平均总耗时：" + (probeReport.count ? (probeReport.totalMs / probeReport.count).toFixed(2) : "0") + " ms" }</Text>
              <Text>{ "最慢耗时：" + probeReport.maxMs.toFixed(2) + " ms" }</Text>
              <Text>{ "超过 8ms：" + probeReport.slowCount + " 次；失败：" + probeReport.failures + " 次" }</Text>
              <Text>{ "原生/属性/解析累计：" + probeReport.processMs.toFixed(1) + " / " + probeReport.propertyMs.toFixed(1) + " / " + probeReport.parseMs.toFixed(1) + " ms" }</Text>
              {probeReport.touch ? (
                <VStack alignment="leading" spacing={4}>
                  <Text>{"原生触摸样本：" + probeReport.touch.count + "；取消：" + probeReport.touch.cancelled}</Text>
                  <Text>{"平均送达/原生/JS：" + [probeReport.touch.deliveryMs, probeReport.touch.nativeMs, probeReport.touch.jsMs].map(value => (value / Math.max(1, probeReport.touch!.count)).toFixed(2)).join(" / ") + " ms"}</Text>
                  <Text>{"最大送达/原生/JS：" + [probeReport.touch.deliveryMaxMs, probeReport.touch.nativeMaxMs, probeReport.touch.jsMaxMs].map(value => value.toFixed(2)).join(" / ") + " ms"}</Text>
                  <Text>{"JS 同步回调 ≥8ms：" + probeReport.touch.jsSlowCount + " 次"}</Text>
                </VStack>
              ) : null}
              {Object.entries(probeReport.stages ?? {}).map(([stage, stat]) => {
                const names: Record<string,string> = { beganDelivery:"按下事件送达", beganNative:"原生分派（按下）",
                  beganJS:"JS 按下回调", endedJS:"JS 抬起回调", spaceEndedJSToHostRequest:"空格抬手 JS 回调至首个宿主写入请求（非屏幕呈现）", beganToHostRequest:"JS 按下至宿主请求",
                  rimeDispatch:"输入控制器（含 Rime）", hostWrite:"宿主写入调用", candidateUI:"候选/UI 更新请求",
                  beganToHapticRequest:"JS 按下至震动请求", hapticCall:"原生震动调用（非实际震感）" };
                return stat ? <Text key={stage}>{(names[stage] ?? stage) + "：" + stat.count + " 次；P50≤" +
                  stat.p50UpperMs.toFixed(2) + " / P95≤" + stat.p95UpperMs.toFixed(2) + " ms"}</Text> : null;
              })}
              <Button title="清除输入性能记录" role="destructive" action={clearProbe} />
            </VStack>
          )
          : <Text foregroundStyle="secondaryLabel">尚无输入采样。</Text>}
      </Section>
      <Section header={<Text>计时范围</Text>}>
        <Text foregroundStyle="secondaryLabel">起点为 keyboard.tsx 及其静态依赖加载完成后、main() 开始执行时；present.return 只表示呈现接口返回，不等于实际画面出现。startup.ready 表示完成首次 Rime 发布，不代表屏幕绘制完成。要比较视觉首帧、系统键盘切换和真正的输入响应延迟，仍需使用 iPhone 真机计时。</Text>
      </Section>
    </List>
  );
}
