import { executeQuick } from "./quick-control";
import { matchesEntity, fullWidthControl, fullWidthAppliance, cardRows } from "./dashboard";
import { RoomTile, EntityTile, EntityRow, SyncBanner, ApplianceTile } from "./list-ui";
import { diagnostics } from "./diagnostics";
import { makeHomeStore } from "./home-store";
import { HomeDashboard, HomeRoom, AppliancePage } from "./home-ui";
import { journal, deviceGuardMessage, PendingRecord } from "./guard";
import { daily, displayPrefs, setDisplayChoice, DisplayPrefs } from "./visibility";
import { useRef } from "scripting";
import {
  NavigationStack,
  Navigation,
  Script,
  List,
  Section,
  HStack,
  VStack,
  Spacer,
  Text,
  Image,
  Button,
  Picker,
  useState,
  useEffect,
} from "scripting";
import { sharedStream, StreamControls, merge, reconcileRows, SyncStatus } from "./sync";
import {
  Profile,
  Entity,
  Snapshot,
  Action,
  profile,
  load,
  loadStates,
  request,
  domain,
  name,
  kind,
  areaID,
  areaFor,
  registryFor,
  invoke,
  favorites,
  saveFavorites,
  freshControlSnapshot,
  loadMetadata,
  applyMetadata,
} from "./api";
import {
  uiRuntime,
  errorText,
  caption,
  ui,
  SectionTitle,
  SearchField,
  BottomNav,
  MenuRow,
  EmptyState,
  flatRow,
  ClearRow,
  layout,
} from "./ui-common";
import { Settings, DisplayManager, BackupPage, DiagnosticsPage } from "./settings-ui";
import { Detail, RegistryList, Devices } from "./device-ui";
import { AutomationEditor, NewAutomation } from "./automation-ui";
import { ConfigList } from "./config-ui";

let loading = false,
  modal = false;
function App() {
  const dismiss = Navigation.useDismiss(),
    [p, setP] = useState(profile()),
    [s, setS] = useState<Snapshot | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [time, setTime] = useState(""),
    [view, setView] = useState("home"),
    [filtersOpen, setFiltersOpen] = useState(false),
    [query, setQuery] = useState(""),
    [room, setRoom] = useState("*"),
    [category, setCategory] = useState("*"),
    [stars, setStars] = useState<string[]>(favorites(p)),
    [entityScope, setEntityScope] = useState("daily"),
    [deviceFilter, setDeviceFilter] = useState(""),
    [prefs, setPrefs] = useState<DisplayPrefs>(displayPrefs(p)),
    [sync, setSync] = useState<SyncStatus>("connecting"),
    [operationError, setOperationError] = useState("");
  const revision = useRef(0);
  const metadataEpoch = useRef(0);
  const syncControls = useRef<StreamControls | null>(null);
  const storeRef = useRef<ReturnType<typeof makeHomeStore> | null>(null);
  if (!storeRef.current) {
    storeRef.current = makeHomeStore();
    storeRef.current.configure(prefs, stars);
  }
  const homeStore = storeRef.current;
  const viewRef = useRef(view);
  const browse = useRef<
    Record<string, { query: string; room: string; category: string; scope: string; device: string }>
  >({});
  const errorRef = useRef(error);
  const syncRef = useRef(sync);
  const canStart = () => !uiRuntime.operation && !loading && !modal;
  const latest = () => homeStore.get()?.snapshot || null;
  function updateError(v: string) {
    if (errorRef.current !== v) {
      errorRef.current = v;
      setError(v);
    }
  }
  function updateSync(v: SyncStatus) {
    if (syncRef.current !== v) {
      syncRef.current = v;
      diagnostics.add(
        v === "live" ? "sync_live" : v === "polling" ? "sync_polling" : "sync_connecting",
      );
      setSync(v);
    }
  }
  function publishSnapshot(next: Snapshot | null, force = false, stamp?: string) {
    const before = latest();
    if (next === before && stamp === undefined) return;
    const previousStructure =
      viewRef.current !== "home" ? homeStore.signature("list-structure") : "";
    homeStore.update(next, stamp);
    const structureChanged =
      viewRef.current !== "home" && previousStructure !== homeStore.signature("list-structure");
    if (
      force ||
      !before ||
      !next ||
      structureChanged ||
      before.registry !== next.registry ||
      before.registryError !== next.registryError ||
      before.areas !== next.areas ||
      before.devices !== next.devices ||
      before.services !== next.services ||
      before.config !== next.config
    )
      setS(next);
  }
  useEffect(() => homeStore.configure(prefs, stars), [homeStore, prefs, stars]);
  function applyEntity(n: Entity) {
    const current = latest();
    if (!current) return;
    const states = merge(current.states, { id: n.entity_id, next: n });
    if (states !== current.states)
      publishSnapshot({ ...current, states }, false, new Date().toLocaleTimeString());
  }
  function applySnapshot(rows: Entity[]) {
    const current = latest();
    if (!current) return;
    const states = reconcileRows(current.states, rows);
    if (states !== current.states)
      publishSnapshot({ ...current, states }, false, new Date().toLocaleTimeString());
  }
  async function reload(full = true, prof = p) {
    if (!prof.token || loading || uiRuntime.operation) return false;
    loading = true;
    const rev = revision.current;
    if (full) {
      metadataEpoch.current++;
      setBusy(true);
    }
    try {
      if (full) {
        const controls = syncControls.current;
        const next = await load(
          prof,
          controls && prof === p ? () => controls.refresh() : undefined,
        );
        const old = latest(),
          meta = old ? applyMetadata(old, next) : next,
          states =
            old && revision.current !== rev
              ? old.states
              : old
                ? reconcileRows(old.states, next.states)
                : next.states;
        publishSnapshot(
          states === meta.states ? meta : { ...meta, states },
          true,
          new Date().toLocaleTimeString(),
        );
      } else {
        const controls = syncControls.current;
        const states = controls && prof === p ? await controls.refresh() : await loadStates(prof);
        const old = latest();
        if (old && revision.current === rev)
          publishSnapshot(
            { ...old, states: reconcileRows(old.states, states) },
            true,
            new Date().toLocaleTimeString(),
          );
      }
      updateError("");
      return true;
    } catch (e) {
      updateError(errorText(e));
      return false;
    } finally {
      loading = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (p.token) reload(true, p);
  }, [p]);
  useEffect(() => {
    if (!p.token) return;
    if (!s) {
      const t = setInterval(() => {
        if (!modal && !uiRuntime.operation) reload(true, p);
      }, 6000);
      return () => clearInterval(t);
    }
    let alive = true,
      timer: any = null,
      running = false,
      dirty = false,
      fallback = false,
      retryNeeded = false;
    function schedule() {
      dirty = true;
      if (!alive || running || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void refreshMetadata();
      }, 250);
    }
    async function refreshMetadata() {
      if (!alive || !dirty || running) return;
      if (loading) {
        schedule();
        return;
      }
      running = true;
      dirty = false;
      const epoch = metadataEpoch.current;
      try {
        const meta = await loadMetadata(p);
        if (!alive) return;
        if (epoch !== metadataEpoch.current || loading) {
          dirty = true;
          return;
        }
        retryNeeded = !!meta.registryError;
        if (retryNeeded) diagnostics.add("metadata_error");
        const old = latest();
        if (old) publishSnapshot(applyMetadata(old, meta));
      } catch (x) {
        if (alive && epoch === metadataEpoch.current && !loading) {
          retryNeeded = true;
          diagnostics.add("metadata_error");
          const old = latest();
          if (old && old.registryError !== "注册信息核实失败，正在重试")
            publishSnapshot({ ...old, registryError: "注册信息核实失败，正在重试" });
        }
      } finally {
        running = false;
        if (alive && dirty) schedule();
      }
    }
    const stop = sharedStream(
      p,
      (states) => {
        revision.current++;
        applySnapshot(states);
        updateError("");
      },
      (status) => {
        updateSync(status);
        if (status === "live") schedule();
      },
      updateError,
      (c) => {
        syncControls.current = c;
      },
      (kind) => {
        if (kind === "fallback") fallback = true;
        schedule();
      },
    );
    const interval = setInterval(() => {
      if (fallback || retryNeeded) schedule();
    }, 60000);
    return () => {
      alive = false;
      clearTimeout(timer);
      clearInterval(interval);
      syncControls.current = null;
      stop();
    };
  }, [p, !!s]);
  async function settings() {
    if (loading || uiRuntime.operation || modal) return;
    modal = true;
    let next: Profile | undefined;
    try {
      await Navigation.present({
        element: (
          <Settings
            initial={p}
            changed={(v) => {
              next = v;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (next) {
      revision.current++;
      setOperationError("");
      updateSync("connecting");
      publishSnapshot(null, true, "");
      setTime("");
      updateError("");
      browse.current = {};
      setFiltersOpen(false);
      viewRef.current = "home";
      setView("home");
      setRoom("*");
      setCategory("*");
      setQuery("");
      setEntityScope("daily");
      setDeviceFilter("");
      setStars(favorites(next));
      setPrefs(displayPrefs(next));
      setP(next);
    }
  }
  function setChoice(id: string, choice: "auto" | "show" | "hide") {
    try {
      setPrefs(setDisplayChoice(p, id, choice));
    } catch (x) {
      setOperationError(errorText(x));
    }
  }
  function toggle(id: string) {
    const current = favorites(p);
    const n = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    saveFavorites(p, n);
    setStars(n);
  }
  async function detail(e: Entity) {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    let changed = false;
    try {
      await Navigation.present({
        element: (
          <Detail
            p={p}
            s={s}
            initial={s.states.find((x) => x.entity_id === e.entity_id) || e}
            fav={stars.includes(e.entity_id)}
            toggleFav={() => toggle(e.entity_id)}
            onChange={() => {
              changed = true;
            }}
            onState={applyEntity}
            onDisplay={() => setPrefs(displayPrefs(p))}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (changed) await reload(true);
  }
  async function quick(e: Entity, a: Action) {
    const s = latest();
    if (!s || loading || uiRuntime.operation || error || operationError || modal) return false;
    if (deviceGuardMessage(p, s, e)) {
      await detail(e);
      return false;
    }
    uiRuntime.operation = true;
    let record: PendingRecord | undefined;
    try {
      const meta = await freshControlSnapshot(p, s, e);
      const after = await executeQuick(
        meta,
        e,
        a,
        () => request(p, "/states/" + encodeURIComponent(e.entity_id)),
        (current, service) => {
          record = journal.beginDevice(p, meta, current);
          return invoke(p, meta, current, service);
        },
      );
      syncControls.current?.adopt(after);
      applyEntity(after);
      if (record) journal.clear(p, record);
      return true;
    } catch (x) {
      diagnostics.add("control_error");
      setOperationError(
        errorText(x) + (record ? " · 请进入设备详情确认上次操作" : " · 请刷新后重试"),
      );
      return false;
    } finally {
      uiRuntime.operation = false;
    }
  }
  async function devices() {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    let changed = false;
    try {
      await Navigation.present({
        element: (
          <Devices
            p={p}
            s={s}
            onChange={() => {
              changed = true;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (changed) await reload(true);
  }
  async function registry() {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    let changed = false;
    try {
      await Navigation.present({
        element: (
          <RegistryList
            p={p}
            s={s}
            onChange={() => {
              changed = true;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (changed) await reload(true);
  }
  async function configView(type: "integrations" | "dashboards") {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    let changed = false;
    try {
      await Navigation.present({
        element: (
          <ConfigList
            p={p}
            type={type}
            s={s}
            onChange={() => {
              changed = true;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    setStars(favorites(p));
    setPrefs(displayPrefs(p));
    if (changed) await reload(true);
  }
  async function editAutomation(e: Entity) {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    let changed = false;
    try {
      await Navigation.present({
        element: (
          <AutomationEditor
            p={p}
            s={s}
            e={e}
            onAttempt={() => {
              changed = true;
            }}
            onDone={() => {
              changed = true;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (changed) await reload(true);
  }
  async function newAutomation() {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    let changed = false;
    try {
      await Navigation.present({
        element: (
          <NewAutomation
            p={p}
            s={s}
            onAttempt={() => {
              changed = true;
            }}
            done={() => {
              changed = true;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (changed) await reload(true);
  }
  async function displayManager() {
    const s = latest();
    if (!s || modal || loading || uiRuntime.operation) return;
    modal = true;
    try {
      await Navigation.present({
        element: <DisplayManager p={p} s={s} done={() => setPrefs(displayPrefs(p))} />,
      });
    } finally {
      modal = false;
    }
    setPrefs(displayPrefs(p));
  }
  async function localTools(type: "backup" | "diagnostics") {
    if (modal || loading || uiRuntime.operation) return;
    modal = true;
    try {
      await Navigation.present({
        element:
          type === "backup" ? (
            <BackupPage
              p={p}
              done={() => {
                const nextStars = favorites(p),
                  nextPrefs = displayPrefs(p);
                setStars(nextStars);
                setPrefs(nextPrefs);
                homeStore.configure(nextPrefs, nextStars);
                const current = latest();
                if (current) publishSnapshot({ ...current }, true);
              }}
            />
          ) : (
            <DiagnosticsPage p={p} status={syncRef.current} />
          ),
      });
    } finally {
      modal = false;
    }
  }
  const all = s?.states || [];
  const browsing = view === "all" || view === "favorites";
  const dailyRows = s && view !== "home" ? all.filter((e) => daily(s, e, prefs, stars)) : [];
  const dailyCount = dailyRows.length;
  const shown =
    !browsing || !s
      ? []
      : view === "favorites" || entityScope === "daily"
        ? dailyRows
        : entityScope === "other"
          ? all.filter((e) => !daily(s, e, prefs, stars))
          : all;
  const roomOf = (e: Entity) => (s ? areaFor(s, areaID(s, e))?.area_id || "" : "");
  const filtered = shown
    .filter(
      (e) =>
        s &&
        (!deviceFilter || registryFor(s, e.entity_id)?.device_id === deviceFilter) &&
        (view !== "favorites" || stars.includes(e.entity_id)) &&
        (room === "*" || roomOf(e) === room) &&
        (category === "*" || domain(e) === category) &&
        matchesEntity(s, e, query),
    )
    .sort(
      (a, b) =>
        Number(stars.includes(b.entity_id)) - Number(stars.includes(a.entity_id)) ||
        name(a).localeCompare(name(b)),
    );
  const groups = new Map<string, Entity[]>();
  for (const e of filtered) {
    const key = roomOf(e);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e);
  }
  const groupRows = [...groups.entries()].sort(
    (a, b) =>
      Number(!a[0]) - Number(!b[0]) ||
      String(s?.areas.find((x) => x.area_id === a[0])?.name || "").localeCompare(
        String(s?.areas.find((x) => x.area_id === b[0])?.name || ""),
      ),
  );
  const changeView = (
    v: string,
    target?: { room?: string; category?: string; scope?: string; device?: string; query?: string },
  ) => {
    if (v === viewRef.current && !target) return;
    browse.current[viewRef.current] = {
      query,
      room,
      category,
      scope: entityScope,
      device: deviceFilter,
    };
    const saved = browse.current[v] || {
        query: "",
        room: "*",
        category: "*",
        scope: "daily",
        device: "",
      },
      next = target
        ? { query: "", room: "*", category: "*", scope: "daily", device: "", ...target }
        : saved;
    setFiltersOpen(false);
    viewRef.current = v;
    const current = latest();
    if (current) setS(current);
    setDeviceFilter(next.device);
    setView(v);
    setRoom(next.room);
    setCategory(next.category);
    setQuery(next.query);
    setEntityScope(next.scope);
  };
  const openRoom = (id: string) => changeView("rooms", { room: id });
  async function openAppliance(id: string) {
    if (loading || modal || uiRuntime.operation) return;
    modal = true;
    let target: Entity | undefined,
      all = false;
    try {
      await Navigation.present({
        element: (
          <AppliancePage
            store={homeStore}
            id={id}
            onEntity={(e) => {
              target = e;
            }}
            onAll={() => {
              all = true;
            }}
          />
        ),
      });
    } finally {
      modal = false;
    }
    if (target) await detail(target);
    else if (all) changeView("all", { device: id, scope: "all" });
  }
  const homeProps = s
    ? {
        s,
        store: homeStore,
        canStart,
        prefs,
        stars,
        busy,
        blocked: !!error || !!operationError,
        sync,
        time,
        detail,
        quick,
        openRoom,
        openRooms: () => changeView("rooms", { room: "*" }),
        openEntities: () => changeView("all", { scope: "daily" }),
        openAppliance,
      }
    : null;
  const favoriteGroups = (() => {
    if (view !== "favorites" || !s) return [];
    const appliances = (homeStore.get()?.model.appliances || []).filter((a) =>
        a.items.some((x) => filtered.some((e) => e.entity_id === x.entity_id)),
      ),
      ids = new Set(appliances.flatMap((a) => a.items.map((e) => e.entity_id))),
      g = new Map<string, { id: string; appliances: typeof appliances; entities: Entity[] }>();
    for (const [id, entities] of groupRows) {
      const remaining = entities.filter((e) => !ids.has(e.entity_id));
      if (remaining.length) g.set(id, { id, appliances: [], entities: remaining });
    }
    for (const a of appliances) {
      const id = s.areas.some((r) => r.area_id === a.areaId) ? a.areaId : "",
        row = g.get(id) || { id, appliances: [], entities: [] };
      row.appliances.push(a);
      g.set(id, row);
    }
    return [...g.values()];
  })();
  const inRoom = view === "rooms" && room !== "*";
  const roomCards =
    s && view === "rooms" && !inRoom
      ? [
          ...s.areas.map((a) => ({ id: a.area_id })),
          ...(dailyRows.some((e) => !roomOf(e)) ? [{ id: "" }] : []),
        ]
      : [];
  const filterLabel = [
    room !== "*" ? (s && areaFor(s, room)?.name) || "未分配区域" : "",
    category !== "*" ? kind({ entity_id: category + ".x", state: "", attributes: {} })[0] : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const resetFilters = () => {
    setQuery("");
    setCategory("*");
    setRoom("*");
    setDeviceFilter("");
    setFiltersOpen(false);
    setEntityScope("daily");
  };
  const pairs = <T,>(rows: T[]): T[][] =>
    Array.from({ length: Math.ceil(rows.length / 2) }, (_, i) => rows.slice(i * 2, i * 2 + 2));
  const rowProps = {
    store: homeStore,
    busy,
    error,
    operationError,
    canStart,
    quick,
    detail,
    stars,
    prefs,
    category,
    editAutomation,
    setChoice,
  };
  const roomTile = (a: { id: string }) => (
    <RoomTile
      key={a.id || "none"}
      store={homeStore}
      id={a.id}
      prefs={prefs}
      stars={stars}
      open={openRoom}
    />
  );
  const tile = (e: Entity) => <EntityTile key={e.entity_id} {...rowProps} id={e.entity_id} />;
  const entityRow = (e: Entity) => <EntityRow key={e.entity_id} {...rowProps} id={e.entity_id} />;
  const mg = (label: string, icon: string, action: () => void, count?: string) => (
    <MenuRow label={label} icon={icon} action={action} count={count} disabled={busy} />
  );
  return (
    <NavigationStack>
      <VStack
        spacing={0}
        background={ui.canvas}
        tint={ui.accent}
        navigationTitle={
          view === "manage"
            ? "管理"
            : view === "rooms"
              ? inRoom
                ? (s && areaFor(s, room)?.name) || "未分配区域"
                : "房间"
              : view === "favorites"
                ? "收藏"
                : view === "all"
                  ? "实体"
                  : ""
        }
        toolbar={{
          topBarLeading: [
            inRoom ? (
              <Button
                disabled={busy}
                action={() => changeView("rooms", { room: "*" })}
                accessibilityLabel="返回全部房间"
              >
                <Image systemName="chevron.left" />
              </Button>
            ) : (
              <Button
                disabled={busy}
                accessibilityLabel="关闭"
                action={() => {
                  if (!uiRuntime.operation) dismiss();
                }}
              >
                <Image systemName="xmark" />
              </Button>
            ),
          ],
          topBarTrailing: [
            ...(view === "home" && s
              ? [
                  <Button
                    disabled={busy}
                    accessibilityLabel="搜索全部实体"
                    action={() => changeView("all", { scope: "all" })}
                  >
                    <Image systemName="magnifyingglass" />
                  </Button>,
                ]
              : []),
            <Button
              disabled={busy || !p.token}
              accessibilityLabel="刷新状态"
              action={() => reload(true)}
            >
              <Image systemName="arrow.clockwise" />
            </Button>,
          ],
        }}
      >
        <List
          listStyle="plain"
          listSectionSpacing={layout.sectionGap}
          scrollContentBackground="hidden"
          background={ui.canvas}
          refreshable={async () => {
            await reload(true);
          }}
        >
          {!p.token ? (
            <Section {...flatRow} listRowBackground={<ClearRow />}>
              <EmptyState
                icon="house.fill"
                title="你的智能家居"
                message="连接 Home Assistant 后，即可按房间查看设备、状态与控制。"
                action={settings}
                label="连接 Home Assistant"
              />
            </Section>
          ) : (
            <>
              {!s && p.token && !busy ? (
                <Section {...flatRow} listRowBackground={<ClearRow />}>
                  <SectionTitle title="本机工具" />
                  {mg("故障诊断", "stethoscope", () => localTools("diagnostics"))}
                  {mg("本机配置备份", "archivebox", () => localTools("backup"))}
                  {mg("连接设置", "network", settings)}
                </Section>
              ) : null}
              {view !== "home" || !s || busy || !!error || !!operationError || !!s.registryError ? (
                <SyncBanner
                  store={homeStore}
                  busy={busy}
                  error={error}
                  operationError={operationError}
                  sync={sync}
                  registryError={s?.registryError}
                  refresh={async () => {
                    if (await reload(true)) setOperationError("");
                  }}
                />
              ) : null}
              {s ? (
                <>
                  {view === "home" ? (
                    <HomeDashboard {...homeProps!} />
                  ) : view === "manage" ? (
                    <>
                      <Section {...flatRow} listRowBackground={<ClearRow />}>
                        <SectionTitle title="家庭设置" />
                        {mg("仪表盘布局", "rectangle.3.group", () => configView("dashboards"))}
                        {mg(
                          "实体显示",
                          "eye",
                          displayManager,
                          String(all.length - dailyCount) + " 已过滤",
                        )}
                        {mg("自动化", "bolt.circle", () =>
                          changeView("all", { scope: "all", category: "automation" }),
                        )}
                        {mg("新建自动化", "plus.circle", newAutomation)}
                      </Section>
                      <Section {...flatRow} listRowBackground={<ClearRow />}>
                        <SectionTitle title="设备与服务" />
                        {mg("集成", "puzzlepiece.extension", () => configView("integrations"))}
                        {mg("设备管理", "cpu", devices, String(s.devices.length))}
                        {mg(
                          "实体管理",
                          "list.bullet.rectangle",
                          registry,
                          String(s.registry.length),
                        )}
                      </Section>
                      <Section {...flatRow} listRowBackground={<ClearRow />}>
                        <SectionTitle title="连接与维护" />
                        {mg("连接设置", "network", settings)}
                        {mg("故障诊断", "stethoscope", () => localTools("diagnostics"))}
                        {mg("本机配置备份", "archivebox", () => localTools("backup"))}
                      </Section>
                    </>
                  ) : (
                    <>
                      {view === "rooms" && room === "*" ? (
                        <Section {...flatRow} listRowBackground={<ClearRow />}>
                          {!roomCards.length ? (
                            <EmptyState
                              icon="house"
                              title="暂无房间"
                              message="为设备分配区域后，即可按房间查看和控制。"
                              action={devices}
                              label="设备管理"
                            />
                          ) : null}
                          {pairs(roomCards).map((pair) => (
                            <HStack
                              key={pair.map((a) => a.id).join("|")}
                              alignment="top"
                              spacing={layout.cardGap}
                            >
                              {pair.map(roomTile)}
                              {pair.length === 1 ? (
                                <Spacer frame={{ maxWidth: "infinity" }} />
                              ) : null}
                            </HStack>
                          ))}
                        </Section>
                      ) : view === "rooms" && room !== "*" ? (
                        <>
                          <Section {...flatRow} listRowBackground={<ClearRow />}>
                            <SearchField title="搜索房间设备" value={query} change={setQuery} />
                            {!homeStore.get()?.rooms.some((r) => r.id === room)
                              ? caption("此房间暂无常用设备，可在全部实体中查看。")
                              : null}
                          </Section>
                          <HomeRoom
                            {...homeProps!}
                            id={room}
                            query={query}
                            showRoomHeader={false}
                          />
                          <Section {...flatRow} listRowBackground={<ClearRow />}>
                            <MenuRow
                              label="查看房间全部实体"
                              icon="list.bullet"
                              action={() => changeView("all", { room, scope: "all" })}
                            />
                          </Section>
                        </>
                      ) : (
                        <>
                          <Section {...flatRow} listRowBackground={<ClearRow />}>
                            {deviceFilter ? (
                              <Button buttonStyle="plain" action={resetFilters}>
                                <HStack frame={{ minHeight: 44 }}>
                                  <Image systemName="chevron.left" foregroundStyle={ui.accent} />
                                  <Text foregroundStyle={ui.ink} lineLimit={1}>
                                    {String(
                                      s.devices.find((d) => d.id === deviceFilter)?.name_by_user ||
                                        s.devices.find((d) => d.id === deviceFilter)?.name ||
                                        "设备实体",
                                    )}
                                  </Text>
                                  <Spacer />
                                  {caption("退出设备筛选")}
                                </HStack>
                              </Button>
                            ) : null}
                            {view === "all" || stars.length || query ? (
                              <SearchField
                                title={
                                  view === "favorites" ? "搜索收藏" : "搜索房间、设备或实体 ID"
                                }
                                value={query}
                                change={setQuery}
                              />
                            ) : null}
                            {view === "all" ? (
                              <>
                                <Picker
                                  title="显示范围"
                                  pickerStyle="segmented"
                                  value={entityScope}
                                  onChanged={(v: string) => {
                                    setEntityScope(v);
                                    setCategory("*");
                                  }}
                                >
                                  <Text tag="daily">常用</Text>
                                  <Text tag="all">全部</Text>
                                  <Text tag="other">已过滤</Text>
                                </Picker>
                                <HStack spacing={8}>
                                  {caption(filtered.length + " 个结果")}
                                  <Spacer minLength={0} />
                                  {filterLabel ? (
                                    <Button
                                      buttonStyle="plain"
                                      accessibilityLabel="清除房间与类型筛选"
                                      action={() => {
                                        setRoom("*");
                                        setCategory("*");
                                      }}
                                    >
                                      <HStack spacing={5} frame={{ minHeight: 44 }}>
                                        <Text
                                          font="caption"
                                          foregroundStyle={ui.accent}
                                          lineLimit={1}
                                        >
                                          {filterLabel}
                                        </Text>
                                        <Image
                                          systemName="xmark.circle.fill"
                                          foregroundStyle={ui.accent}
                                          font="subheadline"
                                        />
                                      </HStack>
                                    </Button>
                                  ) : null}
                                  <Button
                                    buttonStyle="plain"
                                    action={() => setFiltersOpen(!filtersOpen)}
                                  >
                                    <HStack spacing={5} frame={{ minHeight: 44 }}>
                                      <Image
                                        systemName="line.3.horizontal.decrease.circle"
                                        foregroundStyle={ui.accent}
                                      />
                                      <Text font="subheadline" foregroundStyle={ui.accent}>
                                        {filtersOpen ? "收起" : "筛选"}
                                      </Text>
                                    </HStack>
                                  </Button>
                                </HStack>
                                {entityScope === "other"
                                  ? caption("点眼睛恢复显示。HA 隐藏或禁用的实体请在管理页调整。")
                                  : null}
                                {filtersOpen ? (
                                  <VStack
                                    alignment="leading"
                                    spacing={10}
                                    padding={12}
                                    background={ui.surface}
                                    clipShape={{ type: "rect", cornerRadius: 16 }}
                                  >
                                    <Picker title="类型" value={category} onChanged={setCategory}>
                                      <Text tag="*">所有类型</Text>
                                      {[...new Set(shown.map(domain))].sort().map((d) => (
                                        <Text key={d} tag={d}>
                                          {
                                            kind({
                                              entity_id: d + ".x",
                                              state: "",
                                              attributes: {},
                                            })[0]
                                          }
                                        </Text>
                                      ))}
                                    </Picker>
                                    <Picker title="房间" value={room} onChanged={setRoom}>
                                      <Text tag="*">所有房间</Text>
                                      <Text tag="">未分配</Text>
                                      {s.areas.map((a) => (
                                        <Text key={a.area_id} tag={a.area_id}>
                                          {a.name}
                                        </Text>
                                      ))}
                                    </Picker>
                                    <HStack>
                                      <Button
                                        title="重置筛选"
                                        buttonStyle="borderless"
                                        action={resetFilters}
                                      />
                                      <Spacer />
                                      <Button
                                        title="调整实体显示"
                                        buttonStyle="borderless"
                                        action={displayManager}
                                      />
                                    </HStack>
                                  </VStack>
                                ) : null}
                                {category === "automation" ? (
                                  <Button
                                    title="新建自动化"
                                    buttonStyle="borderless"
                                    action={newAutomation}
                                  />
                                ) : null}
                              </>
                            ) : null}
                          </Section>
                          {view === "favorites"
                            ? favoriteGroups.map((g) => (
                                <Section
                                  key={g.id || "none"}
                                  {...flatRow}
                                  listRowBackground={<ClearRow />}
                                >
                                  <SectionTitle
                                    title={
                                      s.areas.find((x) => x.area_id === g.id)?.name || "未分配区域"
                                    }
                                    subtitle={g.entities.length + g.appliances.length + " 个收藏项"}
                                  />
                                  {cardRows([
                                    ...g.entities.map((e) => ({
                                      id: e.entity_id,
                                      view: tile(e),
                                      fullWidth: fullWidthControl(s, e),
                                    })),
                                    ...g.appliances.map((a) => ({
                                      id: "appliance:" + a.id,
                                      view: (
                                        <ApplianceTile
                                          key={a.id}
                                          store={homeStore}
                                          id={a.id}
                                          busy={busy}
                                          detail={detail}
                                          open={openAppliance}
                                        />
                                      ),
                                      fullWidth: fullWidthAppliance(a),
                                    })),
                                  ]).map((pair) => (
                                    <HStack
                                      key={pair.map((x) => x.id).join("|")}
                                      alignment="top"
                                      spacing={8}
                                    >
                                      {pair.map((x) => x.view)}
                                      {pair.length === 1 && !pair[0].fullWidth ? (
                                        <Spacer frame={{ maxWidth: "infinity" }} />
                                      ) : null}
                                    </HStack>
                                  ))}
                                </Section>
                              ))
                            : groupRows.map(([id, entities]) => (
                                <Section
                                  key={id || "none"}
                                  {...flatRow}
                                  listRowBackground={<ClearRow />}
                                >
                                  <SectionTitle
                                    title={
                                      s.areas.find((x) => x.area_id === id)?.name || "未分配区域"
                                    }
                                    subtitle={entities.length + " 个实体"}
                                  />
                                  {entities.map(entityRow)}
                                </Section>
                              ))}
                          {!filtered.length ? (
                            <Section {...flatRow} listRowBackground={<ClearRow />}>
                              <EmptyState
                                icon={view === "favorites" ? "star" : "magnifyingglass"}
                                title={
                                  view === "favorites"
                                    ? query
                                      ? "没有匹配的收藏"
                                      : "暂无可见收藏"
                                    : "未找到匹配实体"
                                }
                                message={
                                  view === "favorites" && !query
                                    ? "在设备详情点星标收藏，已隐藏的实体可在管理页恢复。"
                                    : "换个关键词，或清除当前筛选。"
                                }
                                action={
                                  view === "favorites" && !query
                                    ? () => changeView("all", { scope: "daily" })
                                    : resetFilters
                                }
                                label={view === "favorites" && !query ? "浏览常用实体" : "清除筛选"}
                              />
                            </Section>
                          ) : null}
                        </>
                      )}
                    </>
                  )}
                </>
              ) : null}
            </>
          )}
        </List>
        {p.token ? (
          <VStack
            padding={{ top: 6, bottom: 7, leading: layout.pageInset, trailing: layout.pageInset }}
            background={ui.canvas}
          >
            <BottomNav selected={view} change={changeView} />
          </VStack>
        ) : null}
      </VStack>
    </NavigationStack>
  );
}

async function main() {
  await Navigation.present({ element: <App /> });
  Script.exit();
}
main().catch((e) => Script.exit(JSON.stringify({ error: errorText(e) })));
