import {
  productModelTests,
  deviceCardTests,
  illuminationTests,
  environmentBatteryTests,
} from "./dashboard.test";
import { fullWidthControl, fullWidthAppliance, metricValue } from "../dashboard";
import { RoomTile, EntityTile, EntityRow, SyncBanner } from "../list-ui";
import { backupTests } from "./preferences.test";
import { diagnosticTests } from "./diagnostics.test";
import { localeTests } from "./locale.test";
import { makeHomeStore } from "../home-store";
import {
  homeFilterTests,
  homeStoreTests,
  listScopeTests,
  cardScopeTests,
  scopedBenchmark,
} from "./home-store.test";
import { HomeDashboard } from "../home-ui";
import { journal } from "../guard";
import { journalTests } from "./guard.test";
import { dashboardModel, dashboardPresentation, deviceName, applianceValue } from "../dashboard";
import { dashboardTests, presentationTests, applianceTests } from "./dashboard.test";
import { classify, daily, displayPrefs, saveDisplayPrefs, setDisplayChoice } from "../visibility";
import { displayTests } from "./visibility.test";
import { handlers, localViews, layouts, saveLayouts } from "../advanced";
import { recoveryTests, advancedTests, extraTests } from "./advanced.test";
import { Chart, LineChart, ImageRenderer } from "scripting";
import { listConfig, dashboard, automationConfig } from "../config";
import { configTests, ruleTests } from "./config.test";
import { Script, List, Section, HStack, VStack, Spacer, Text, Image, Slider } from "scripting";
import { stream, makeSharedStream, StreamControls, history } from "../sync";
import {
  sharedTests,
  raceTests,
  partialUpdateTests,
  orderedStateTests,
  registryEventTests,
  syncTests,
} from "./sync.test";
import {
  Profile,
  Entity,
  Snapshot,
  Action,
  profile,
  load,
  loadStates,
  wsCommands,
  domain,
  name,
  areaID,
  unavailable,
  actions,
  ranges,
  favorites,
  freshControlSnapshot,
} from "../api";
import { selftest, controlSafetyTests, indexedControlTests, metadataTests } from "./api.test";
import {
  errorText,
  caption,
  ui,
  SectionTitle,
  BottomNav,
  MenuRow,
  EmptyState,
  flatRow,
  ClearRow,
  layout,
} from "../ui-common";
import { visualTests } from "./ui-common.test";
import { BackupContent, DiagnosticsContent } from "../settings-ui";
import { ControlPanel, RangeControl } from "../device-ui";
import { executeQuick, confirmedQuickState } from "../quick-control";

export async function quickUpdateTests() {
  const e: Entity = { entity_id: "switch.test", state: "off", attributes: {} },
    on: Entity = { ...e, state: "on" },
    s: Snapshot = {
      states: [e],
      registry: [],
      services: { switch: { turn_on: {}, turn_off: {} } },
      config: {},
      areas: [],
      devices: [],
      registryError: "",
    },
    a: Action = { service: "turn_on", label: "开启" };
  const rejects = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      return false;
    } catch {
      return true;
    }
  };
  let reads = 0,
    writes = 0;
  const result = await executeQuick(
    s,
    e,
    a,
    async () => (++reads === 1 ? e : on),
    async (current, service) => {
      if (current === e && service === "turn_on") writes++;
    },
  );
  const rejected = await rejects(() =>
    executeQuick(
      s,
      e,
      a,
      async () => on,
      async () => {
        writes++;
      },
    ),
  );
  const mismatch = await rejects(() =>
    executeQuick(
      s,
      e,
      a,
      async () => ({ ...e, entity_id: "switch.other" }),
      async () => {
        writes++;
      },
    ),
  );
  let failedReads = 0,
    failedWrites = 0;
  const writeFailure = await rejects(() =>
    executeQuick(
      s,
      e,
      a,
      async () => {
        failedReads++;
        return e;
      },
      async () => {
        failedWrites++;
        throw Error("模拟请求失败");
      },
    ),
  );
  let staleReads = 0,
    staleWrites = 0;
  const unconfirmed = await rejects(() =>
    executeQuick(
      s,
      e,
      a,
      async () => {
        staleReads++;
        return e;
      },
      async () => {
        staleWrites++;
      },
    ),
  );
  let unavailableReads = 0,
    unavailableWrites = 0;
  const invalid = await rejects(() =>
    executeQuick(
      s,
      e,
      a,
      async () => (++unavailableReads === 1 ? e : { ...e, state: "unavailable" }),
      async () => {
        unavailableWrites++;
      },
    ),
  );
  return {
    quickSingleWrite: reads === 2 && writes === 1 && result === on,
    quickStaleRejected: rejected,
    quickMismatchRejected: mismatch,
    quickWriteFailureNoRetry: writeFailure && failedReads === 1 && failedWrites === 1,
    quickUnconfirmedReadback: unconfirmed && staleReads === 2 && staleWrites === 1,
    quickUnavailableReadback: invalid && unavailableReads === 2 && unavailableWrites === 1,
    quickConfirmedClimate: confirmedQuickState(
      { entity_id: "climate.test", state: "cool", attributes: {} },
      "turn_on",
    ),
    quickConfirmedMedia:
      confirmedQuickState(
        { entity_id: "media_player.test", state: "paused", attributes: {} },
        "media_pause",
      ) &&
      !confirmedQuickState(
        { entity_id: "media_player.test", state: "playing", attributes: {} },
        "media_pause",
      ),
  };
}
async function main() {
  if (Script.queryParameters?.visualcheck === "1") {
    const p = profile(),
      s = await load(p),
      result: any = {};
    const frame = { width: 390, height: 844 };
    const candidates = s.states.filter(
      (e) => ["light", "climate", "media_player", "select"].includes(domain(e)) && !unavailable(e),
    );
    const samples = ["light", "climate", "media_player", "select"]
      .map((d) => candidates.find((e) => domain(e) === d && actions(s, e).length > 0))
      .filter(Boolean) as Entity[];
    const previews: any[] = [
      [
        "navigation",
        <VStack frame={{ width: 390, height: 100 }} padding={16} background={ui.canvas}>
          <BottomNav selected="home" change={() => {}} />
        </VStack>,
      ],
      [
        "management",
        <List frame={frame} listStyle="plain" background={ui.canvas}>
          <Section {...flatRow} listRowBackground={<ClearRow />}>
            <SectionTitle title="设备与实体" />
            <MenuRow label="设备管理" icon="cpu" count="35" action={() => {}} />
            <MenuRow label="实体管理" icon="list.bullet.rectangle" count="289" action={() => {}} />
            <MenuRow label="自动化" icon="bolt.circle" action={() => {}} />
          </Section>
        </List>,
      ],
      [
        "empty",
        <VStack frame={{ width: 390, height: 300 }} padding={16} background={ui.canvas}>
          <EmptyState
            title="暂无收藏"
            icon="star"
            message="打开设备详情，点击星标即可加入收藏。"
            action={() => {}}
            label="浏览实体"
          />
        </VStack>,
      ],
    ];
    for (const e of samples) {
      previews.push([
        domain(e),
        <List listStyle="plain" background={ui.canvas} frame={frame}>
          <ControlPanel e={e} controls={actions(s, e)} busy={true} perform={async () => false} />
          {ranges(s, e).length ? (
            <Section {...flatRow} listRowBackground={<ClearRow />}>
              {ranges(s, e).map((r) => (
                <RangeControl key={r.field} r={r} disabled={true} apply={async () => false} />
              ))}
            </Section>
          ) : null}
        </List>,
      ]);
    }
    for (const [k, v] of previews)
      try {
        result[k] = !!(await ImageRenderer.toPNGData(v));
      } catch (x) {
        result[k] = errorText(x);
      }
    Script.exit(JSON.stringify(result));
    return;
  }
  if (Script.queryParameters?.listrender === "1") {
    const p = profile(),
      s = await load(p),
      store = makeHomeStore(),
      prefs = displayPrefs(p),
      stars = favorites(p);
    store.configure(prefs, stars);
    store.update(s, "test");
    const e = s.states.find((e) => daily(s, e, prefs, stars))!,
      props = {
        store,
        busy: false,
        error: "",
        operationError: "",
        canStart: () => false,
        quick: async () => false,
        detail: () => {},
        stars,
        prefs,
        category: "*",
        editAutomation: () => {},
        setChoice: () => {},
      };
    const frame = { width: 390, height: 844 },
      out: any = {};
    const views = [
      [
        "room",
        <List frame={frame}>
          <Section>
            <RoomTile
              store={store}
              id={s.areas[0]?.area_id || ""}
              prefs={prefs}
              stars={stars}
              open={() => {}}
            />
          </Section>
        </List>,
      ],
      [
        "tile",
        <List frame={frame}>
          <Section>
            <EntityTile {...props} id={e.entity_id} />
          </Section>
        </List>,
      ],
      [
        "entity",
        <List frame={frame}>
          <Section>
            <EntityRow {...props} id={e.entity_id} />
          </Section>
        </List>,
      ],
      [
        "banner",
        <List frame={frame}>
          <SyncBanner
            store={store}
            busy={false}
            error=""
            operationError=""
            sync="live"
            refresh={async () => {}}
          />
        </List>,
      ],
      ["backup", <BackupContent p={p} done={() => {}} dismiss={() => {}} preview={true} />],
      ["diagnostics", <DiagnosticsContent p={p} status="live" dismiss={() => {}} preview={true} />],
    ] as const;
    for (const [key, v] of views)
      try {
        out[key] = !!(await ImageRenderer.toPNGData(v));
      } catch (e) {
        out[key] = errorText(e);
      }
    out.pasteboard =
      typeof Pasteboard !== "undefined" &&
      typeof Pasteboard.setItems === "function" &&
      typeof Pasteboard.getString === "function";
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.scopecheck === "1") {
    const p = profile(),
      s = await load(p);
    Script.exit(JSON.stringify(scopedBenchmark(s, displayPrefs(p), favorites(p))));
    return;
  }
  if (Script.queryParameters?.productioncheck === "1") {
    const p = profile(),
      out: any = {},
      s = await load(p),
      e = s.states.find(
        (e) =>
          domain(e) === "switch" &&
          !unavailable(e) &&
          s.registry.some((r) => r.entity_id === e.entity_id),
      );
    out.registry = {
      areas: s.areas.length,
      devices: s.devices.length,
      entities: s.registry.length,
      error: s.registryError,
    };
    if (e) {
      try {
        const meta = await freshControlSnapshot(p, s, e);
        out.preflight = {
          ok: !meta.registryError,
          entity: e.entity_id,
          actionCount: actions(meta, e).length,
        };
      } catch (x) {
        out.preflight = { ok: false, error: errorText(x) };
      }
    }
    const temp: Profile = {
        base: "http://ha-journal-audit-" + Date.now() + ".invalid",
        token: "test",
      },
      key = "ha.pending.v1." + temp.base,
      test: Entity = { entity_id: "switch.audit", state: "off", attributes: {} };
    try {
      const rec = journal.beginDevice(temp, { ...s, registry: [] }, test);
      out.journal = {
        stored: journal.device(temp, { ...s, registry: [] }, test)?.stamp === rec.stamp,
      };
      journal.clear(temp, rec);
      out.journal.cleared = journal.read(temp).length === 0;
    } finally {
      Keychain.remove(key);
      out.journal = { ...out.journal, cleaned: Keychain.get(key) == null };
    }
    out.subscriptions = {};
    await new Promise<void>((resolve) => {
      let stop = () => {},
        done = false;
      function finish() {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop();
        resolve();
      }
      const timer = setTimeout(finish, 12000);
      stop = stream(
        p,
        (rows) => {
          out.liveRows = rows.length;
          if (
            out.subscriptions[2] !== undefined &&
            out.subscriptions[3] !== undefined &&
            out.subscriptions[4] !== undefined
          )
            finish();
        },
        (status) => {
          out.status = status;
        },
        (error) => {
          out.error = error;
        },
        {
          registryStatus: (id, ok) => {
            out.subscriptions[id] = ok;
            if (
              out.liveRows &&
              out.subscriptions[2] !== undefined &&
              out.subscriptions[3] !== undefined &&
              out.subscriptions[4] !== undefined
            )
              finish();
          },
        },
      );
    });
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.dashboardrender === "1") {
    const p = profile(),
      s = await load(p),
      out: any = {};
    try {
      const image = await ImageRenderer.toPNGData(
        <List
          frame={{ width: 390, height: 844 }}
          listStyle="plain"
          listSectionSpacing={layout.sectionGap}
          scrollContentBackground="hidden"
          background={ui.canvas}
        >
          <HomeDashboard
            s={s}
            prefs={displayPrefs(p)}
            stars={favorites(p)}
            busy={false}
            blocked={true}
            detail={() => {}}
            quick={() => {}}
            openRoom={() => {}}
            openRooms={() => {}}
            openEntities={() => {}}
            openAppliance={() => {}}
          />
        </List>,
      );
      out.dashboardRender = !!image;
    } catch (e) {
      out.error = errorText(e);
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.dashboardcheck === "1") {
    const p = profile(),
      s = await load(p),
      m = dashboardModel(s, displayPrefs(p), favorites(p));
    Script.exit(
      JSON.stringify({
        weather: m.weather?.entity_id,
        weatherAvailable: !!m.weather && !unavailable(m.weather),
        outdoor: Object.keys(m.outdoor).filter((k) => !!m.outdoor[k]),
        environment: m.environment.map((x) => ({ room: x.title, count: x.metrics.length })),
        controls: m.controlGroups.map((x) => ({ group: x.title, count: x.items.length })),
        power: m.power.length,
        battery: m.battery.length,
        alarms: m.alarms.length,
        activeAlarms: m.alerts.length,
        offline: m.offline.length,
        other: m.otherMetrics.length,
        appliances: m.appliances.map((a) => ({
          name: a.title,
          area: a.area,
          offline: a.offline,
          count: a.items.length,
          status: applianceValue(a.status, s),
          program: applianceValue(a.program, s),
          remaining: applianceValue(a.remaining, s),
        })),
        presentation: {
          rooms: dashboardPresentation(s, m, favorites(p)).rooms.map((r) => ({
            title: r.title,
            controls: r.controls.map((e) => deviceName(s, e)),
            appliances: r.appliances.map((a) => a.title),
            environment: r.environment.length,
            environmentBattery: r.environmentBattery.map((x) => ({
              name: x.label,
              value: metricValue(x.entity),
            })),
            fullWidth: [
              ...r.controls.filter((e) => fullWidthControl(s, e)).map((e) => deviceName(s, e)),
              ...r.appliances.filter(fullWidthAppliance).map((a) => a.title),
            ],
            power: r.power.length,
            battery: r.battery.length,
            pinned: r.pinned.length,
            other: r.other.length,
            alarms: r.alarms.length,
            offline: r.offline,
          })),
        },
        covered: m.covered,
        daily: s.states.filter((e) => daily(s, e, displayPrefs(p), favorites(p))).length,
      }),
    );
    return;
  }
  if (Script.queryParameters?.slidercheck === "1") {
    const out: any = {};
    try {
      const png = await ImageRenderer.toPNGData(
        <VStack frame={{ width: 300, height: 100 }}>
          <Slider
            min={0}
            max={100}
            step={1}
            value={50}
            onChanged={() => {}}
            onEditingChanged={() => {}}
          />
        </VStack>,
      );
      out.sliderRender = !!png;
    } catch (x) {
      out.error = errorText(x);
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.sharedcheck === "1") {
    const p = profile(),
      out: any = { starts: 0, stops: 0 };
    const hub = makeSharedStream((p, a, b, c, d) => {
      out.starts++;
      const stop = stream(p, a, b, c, d);
      return () => {
        out.stops++;
        stop();
      };
    });
    let controls: StreamControls | undefined,
      controls2: StreamControls | undefined,
      stopA = () => {},
      stopB = () => {},
      live = false;
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("共享订阅超时")), 18000);
        stopA = hub.subscribe(
          p,
          {
            states: (r) => {
              out.a = r.length;
            },
            status: (status) => {
              if (status === "live") {
                live = true;
                clearTimeout(timer);
                resolve();
              }
            },
            error: (msg) => {
              if (msg) out.error = msg;
            },
          },
          (c) => {
            controls = c;
          },
        );
      });
      stopB = hub.subscribe(
        p,
        {
          states: (r) => {
            out.b = r.length;
          },
          status: (status) => {
            out.bStatus = status;
          },
          error: (msg) => {
            if (msg) out.bError = msg;
          },
        },
        (c) => {
          controls2 = c;
        },
      );
      if (!controls || !controls2) throw Error("共享控制接口缺失");
      out.sameControls = controls === controls2;
      const first = controls.refresh(),
        second = controls2.refresh();
      out.coalesced = first === second;
      const result = await Promise.all([first, second]);
      out.refreshed = result[0].length;
      out.sameResult = result[0] === result[1];
      stopB();
      out.afterChildClose = out.stops;
      out.live = live;
      stopA();
      out.closed = out.stops === 1;
    } finally {
      stopB();
      stopA();
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.chaincheck === "1") {
    const p: Profile = { base: "http://ha-chain-" + Date.now() + ".invalid", token: "" },
      key = "ha.preferences.v1." + p.base,
      out: any = {};
    try {
      setDisplayChoice(p, "light.test", "hide");
      setDisplayChoice(p, "switch.test", "show");
      out.individual =
        displayPrefs(p)["light.test"] === "hide" && displayPrefs(p)["switch.test"] === "show";
      setDisplayChoice(p, "light.test", "auto");
      out.resetOne = !displayPrefs(p)["light.test"] && displayPrefs(p)["switch.test"] === "show";
    } finally {
      Keychain.remove(key);
      out.cleaned = Keychain.get(key) == null;
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.displaylocalcheck === "1") {
    const p: Profile = { base: "http://ha-display-audit-" + Date.now() + ".invalid", token: "" },
      key = "ha.preferences.v1." + p.base,
      out: any = {};
    try {
      saveDisplayPrefs(p, { "light.test": "hide", "switch.test": "show" });
      const r = displayPrefs(p);
      out.saved = r["light.test"] === "hide" && r["switch.test"] === "show";
      saveDisplayPrefs(p, {});
      out.reset = Object.keys(displayPrefs(p)).length === 0;
    } finally {
      Keychain.remove(key);
      out.cleaned = Keychain.get(key) == null;
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.displaycheck === "1") {
    const p = profile(),
      s = await load(p),
      prefs = displayPrefs(p),
      stars = favorites(p),
      byClass: Record<string, number> = {},
      byReason: Record<string, number> = {},
      shown: any[] = [],
      hidden: any[] = [];
    for (const e of s.states) {
      const c = classify(s, e);
      byClass[c.kind] = (byClass[c.kind] || 0) + 1;
      const yes = daily(s, e, prefs, stars);
      if (yes) shown.push({ id: e.entity_id, name: name(e), unavailable: unavailable(e) });
      else {
        byReason[c.reason] = (byReason[c.reason] || 0) + 1;
        hidden.push({ id: e.entity_id, name: name(e), reason: c.reason });
      }
    }
    Script.exit(
      JSON.stringify({
        total: s.states.length,
        visible: shown.length,
        hidden: hidden.length,
        byClass,
        byReason,
        shown,
        manual: Object.keys(prefs).length,
        favorites: stars.length,
        registryError: s.registryError,
      }),
    );
    return;
  }
  if (Script.queryParameters?.entityaudit === "1") {
    const s = await load(profile());
    Script.exit(
      JSON.stringify(
        s.states.map((e) => {
          const r = s.registry.find((x) => x.entity_id === e.entity_id),
            d = s.devices.find((x) => x.id === r?.device_id);
          return {
            id: e.entity_id,
            n: name(e),
            state: unavailable(e) ? "unavailable" : e.state === "unknown" ? "unknown" : "available",
            cat: r?.entity_category || "",
            platform: r?.platform || "",
            hidden: !!r?.hidden_by,
            disabled: !!r?.disabled_by,
            dc: e.attributes?.device_class || r?.device_class || "",
            unit: e.attributes?.unit_of_measurement || "",
            device: d?.name_by_user || d?.name || "",
            area: areaID(s, e),
          };
        }),
      ),
    );
    return;
  }
  if (Script.queryParameters?.selftest === "1") {
    const r = await selftest();
    const races = await raceTests();
    const checks = {
      ...r.checks,
      ...syncTests(),
      ...configTests(),
      ...ruleTests(),
      ...advancedTests(),
      ...recoveryTests(),
      ...extraTests(),
      ...displayTests(),
      ...sharedTests(),
      ...dashboardTests(),
      ...presentationTests(),
      ...applianceTests(),
      ...partialUpdateTests(),
      ...homeStoreTests(),
      ...homeFilterTests(),
      ...listScopeTests(),
      ...visualTests(),
      ...productModelTests(),
      ...deviceCardTests(),
      ...illuminationTests(),
      ...environmentBatteryTests(),
      ...cardScopeTests(),
      ...backupTests(),
      ...diagnosticTests(),
      ...localeTests(),
      ...(await indexedControlTests()),
      ...orderedStateTests(),
      ...registryEventTests(),
      ...metadataTests(),
      ...controlSafetyTests(),
      ...journalTests(),
      ...(await quickUpdateTests()),
      ...races,
    };
    Script.exit(
      JSON.stringify({
        checks,
        passed: Object.values(checks).filter(Boolean).length,
        total: Object.keys(checks).length,
      }),
    );
    return;
  }
  if (Script.queryParameters?.configcheck === "1") {
    const p = profile(),
      out: any = {};
    try {
      out.flowHandlers = (await handlers(p)).length;
    } catch (x) {
      out.flowHandlersError = errorText(x);
    }
    try {
      const snap = await load(p);
      out.localViews = localViews(snap).length;
    } catch (x) {
      out.localViewsError = errorText(x);
    }
    for (const t of ["integrations", "dashboards"] as const) {
      try {
        const entries = await listConfig(p, t);
        out[t] = entries.length;
        if (t === "integrations") {
          out.integrationCapabilities = {
            ids: entries.filter((x) => typeof x.entry_id === "string").length,
            unloadSupported: entries.filter((x) => x.supports_unload === true).length,
            disabled: entries.filter((x) => !!x.disabled_by).length,
          };
        }
      } catch (x) {
        out[t + "Error"] = errorText(x);
      }
    }
    try {
      const cfg = await dashboard(p, "");
      out.defaultViews = cfg.views.length;
      out.defaultNote = cfg.note || "";
    } catch (x) {
      out.dashboardError = errorText(x);
    }
    out.dashboardChecks = [];
    for (const item of await listConfig(p, "dashboards")) {
      try {
        const cfg = await dashboard(p, item.url_path || "");
        out.dashboardChecks.push({
          readable: !cfg.note,
          views: cfg.views.length,
          note: cfg.note || "",
        });
      } catch (x) {
        out.dashboardChecks.push({ readable: false, error: errorText(x) });
      }
    }
    const rows = await loadStates(p);
    out.automation = [];
    for (const e of rows.filter((e) => domain(e) === "automation")) {
      try {
        const r = await automationConfig(p, e);
        out.automation.push({ readable: true, blueprint: !!r.data.use_blueprint });
      } catch (x) {
        out.automation.push({ readable: false, error: errorText(x) });
      }
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.localcheck === "1") {
    const p: Profile = { base: "http://ha-audit-" + Date.now() + ".invalid", token: "" },
      key = "ha.preferences.v1." + p.base,
      out: any = {};
    try {
      saveLayouts(p, [{ id: "test", title: "Test", entities: ["light.test", "light.test"] }]);
      const r = layouts(p);
      out.writeRead = r.length === 1 && r[0].entities.length === 1;
      saveLayouts(p, []);
      out.empty = layouts(p).length === 0;
    } finally {
      Keychain.remove(key);
      out.cleaned = Keychain.get(key) == null;
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.rendercheck === "1") {
    const out: any = {};
    try {
      const image = await ImageRenderer.toPNGData(
        <VStack
          spacing={12}
          frame={{ width: 320, height: 240 }}
          background="systemGroupedBackground"
        >
          <HStack>
            <Image systemName="house.fill" font="title2" foregroundStyle="systemBlue" />
            <Text font="headline">Home Assistant</Text>
            <Spacer />
          </HStack>
          <HStack>
            <VStack
              alignment="leading"
              spacing={8}
              padding={12}
              background="secondarySystemGroupedBackground"
              clipShape={{ type: "rect", cornerRadius: 14 }}
            >
              <Image systemName="lightbulb.fill" foregroundStyle="systemOrange" />
              <Text font="subheadline">设备卡片</Text>
              {caption("开启")}
            </VStack>
            <VStack
              alignment="leading"
              spacing={8}
              padding={12}
              background="secondarySystemGroupedBackground"
              clipShape={{ type: "rect", cornerRadius: 14 }}
            >
              <Image systemName="thermometer" foregroundStyle="systemBlue" />
              <Text font="subheadline">空调</Text>
              {caption("制冷")}
            </VStack>
          </HStack>
        </VStack>,
      );
      out.cardRender = !!image;
    } catch (x) {
      out.cardError = errorText(x);
    }
    try {
      const data = await ImageRenderer.toPNGData(
        <Chart frame={{ width: 280, height: 160 }} chartXAxis="visible" chartYAxis="visible">
          <LineChart
            marks={[
              { label: new Date("2026-12-01T00:00:00Z"), value: 10 },
              { label: new Date("2026-12-01T01:00:00Z"), value: 15 },
            ]}
          />
        </Chart>,
      );
      out.chartRender = !!data;
    } catch (x) {
      out.chartError = errorText(x);
    }
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.eventcheck === "1") {
    const p = profile(),
      out: any = { events: 0, pongs: 0 };
    await new Promise<void>((resolve) => {
      let stop = () => {};
      const timer = setTimeout(() => {
        stop();
        resolve();
      }, 22000);
      stop = stream(
        p,
        (rows) => {
          out.states = rows.length;
        },
        (status) => {
          out.status = status;
        },
        (err) => {
          out.error = err;
        },
        {
          event: () => {
            out.events++;
          },
          pong: () => {
            out.pongs++;
          },
        },
      );
    });
    Script.exit(JSON.stringify(out));
    return;
  }
  if (Script.queryParameters?.reconnectcheck === "1") {
    const p = profile();
    const r: any = { events: 0, pongs: 0, liveCount: 0, forced: false };
    await new Promise<void>((resolve) => {
      let stop = () => {},
        force = () => {};
      const timer = setTimeout(() => {
        stop();
        resolve();
      }, 23000);
      stop = stream(
        p,
        (rows) => {
          r.states = rows.length;
        },
        (status) => {
          if (status === "live") {
            r.liveCount++;
            if (r.liveCount === 1)
              setTimeout(() => {
                r.forced = true;
                force();
              }, 3500);
            else if (r.liveCount === 2) r.reconnected = true;
          }
        },
        (err) => {
          r.error = err;
        },
        {
          socket: (fn) => {
            force = fn;
          },
          event: () => {
            r.events++;
          },
          pong: () => {
            r.pongs++;
            if (r.reconnected) {
              clearTimeout(timer);
              stop();
              resolve();
            }
          },
        },
      );
    });
    Script.exit(JSON.stringify(r));
    return;
  }
  if (Script.queryParameters?.synccheck === "1") {
    const p = profile();
    const result: any = {};
    await new Promise<void>((resolve) => {
      let stop: () => void = () => {};
      const timer = setTimeout(() => {
        stop();
        resolve();
      }, 18000);
      stop = stream(
        p,
        (rows) => {
          result.states = rows.length;
        },
        (status) => {
          result.status = status;
          if (status === "live") {
            clearTimeout(timer);
            stop();
            resolve();
          }
        },
        (err) => {
          result.error = err;
        },
      );
    });
    const rows = await loadStates(p);
    const sensor = rows.find((e) => domain(e) === "sensor" && !unavailable(e));
    if (sensor) {
      try {
        result.historyRows = (await history(p, sensor.entity_id, 6)).length;
        result.historyOK = true;
      } catch (x) {
        result.historyError = errorText(x);
      }
    }
    Script.exit(JSON.stringify(result));
    return;
  }
  if (Script.queryParameters?.livecheck === "1") {
    const p = profile();
    if (!p.token) {
      Script.exit(JSON.stringify({ configured: false }));
      return;
    }
    const s = await load(p);
    const summary: Record<string, any> = {};
    for (const e of s.states) {
      const d = domain(e),
        row = summary[d] || (summary[d] = { count: 0, available: 0, controllable: 0, assigned: 0 });
      row.count++;
      if (!unavailable(e)) row.available++;
      if (actions(s, e).length || ranges(s, e).length) row.controllable++;
      if (areaID(s, e)) row.assigned++;
    }
    let subscription = false;
    try {
      const r = await wsCommands(p, [{ type: "subscribe_events", event_type: "state_changed" }]);
      subscription = !!r[0]?.ok;
    } catch {}
    Script.exit(
      JSON.stringify({
        configured: true,
        entities: s.states.length,
        areas: s.areas.length,
        devices: s.devices.length,
        registry: s.registry.length,
        registryError: s.registryError,
        serviceDomains: Object.keys(s.services).length,
        summary,
        subscription,
      }),
    );
    return;
  }
  Script.exit(JSON.stringify({ error: "请选择开发测试模式" }));
}
main().catch((e) => Script.exit(JSON.stringify({ error: errorText(e) })));
