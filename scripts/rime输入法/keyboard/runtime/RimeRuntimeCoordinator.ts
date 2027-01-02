import type { ChineseLayoutId } from "../../contracts/preferences";
import { readLitePredictionMode } from "../../settings/litePrediction";
import { RimeEngine } from "../../core/rime/RimeEngine";
import {
  describeSchemes,
  listInstalledRimeSchemes,
  listRuntimeSupportedRimeSchemes,
  resolveSchemaForChineseLayout
} from "../../core/rime/SchemeCatalog";
import { prepareT9BridgeRuntime } from "../../core/rime/T9BridgeRuntime";
import { prepareCorrectionRuntime } from "../../core/rime/CorrectionRuntime";
import type { StartupTrace } from "./StartupTrace";

type RuntimeSchemas = Awaited<ReturnType<typeof Rime.listSchemas>>;

export type InitialSchemaPrefetch = {
  start(): void;
  take(): Promise<RuntimeSchemas | null> | null;
};

/** Only overlap the documented asynchronous, read-only schema list request.
 * Keep native Session construction, repair/deploy and publication in the
 * mounted effect. This is per-presentation, never persisted or reused on a
 * subsequent schema/layout selection.
 */
export function createInitialSchemaPrefetch(trace?: StartupTrace | null): InitialSchemaPrefetch {
  let pending: Promise<RuntimeSchemas | null> | null = null;
  let taken = false;
  return {
    start() {
      if (taken || pending) return;
      pending = Promise.resolve().then(async () => {
        try {
          if (!Rime.isSetUp || Rime.isDeploying) return null;
          trace?.mark("rime.schemas.prefetch.begin");
          const schemas = await Rime.listSchemas();
          trace?.mark("rime.schemas.prefetch.end");
          return schemas;
        } catch {
          // An opportunistic read is optional. The mounted path owns error
          // reporting (and normal initialization if setup wasn't ready).
          trace?.mark("rime.schemas.prefetch.failed");
          return null;
        }
      });
    },
    take() {
      if (taken) return null;
      taken = true;
      const request = pending;
      pending = null;
      return request?.then(schemas =>
        Rime.isSetUp && !Rime.isDeploying ? schemas : null) ?? null;
    }
  };
}

export type RimeRuntimeRequest = {
  /** The first effect can adopt a single warm list request started after present. */
  initialSchemaPrefetch?: InitialSchemaPrefetch;
  chineseLayout: ChineseLayoutId;
  preferredSchemaId: string;
  /** True after the requesting keyboard view has been torn down. */
  isCancelled?: () => boolean;
  startupTrace?: StartupTrace | null;
};

export class RimeRuntimeCancelled extends Error {
  constructor() { super("Rime keyboard initialization cancelled"); }
}

async function buildRuntime(request: RimeRuntimeRequest): Promise<RimeEngine> {
  const requireActive = () => {
    if (request.isCancelled?.()) throw new RimeRuntimeCancelled();
  };
  const trace = request.startupTrace;
  if (trace) {
    const version = (globalThis as any).Script?.metadata?.version;
    if (typeof version === "string" && /^[0-9.]+$/.test(version) && version.length < 25)
      trace.mark("script.version." + version);
  }
  requireActive();
  if (!Rime.isSetUp) {
    trace?.mark("rime.setup.begin");
    await Rime.setup();
    trace?.mark("rime.setup.end");
  } else {
    trace?.mark("rime.setup.skipped");
  }
  requireActive();

  // Snapshot the documented engine-wide deployment flag only while tracing.
  // This flag does not prove what work the native engine performs internally.
  if (trace) {
    const deploying = Rime.isDeploying;
    if (typeof deploying === "boolean") {
      trace.mark(deploying
        ? "rime.deployStatus.beforeSchemas.busy"
        : "rime.deployStatus.beforeSchemas.idle");
    }
  }
  trace?.mark("rime.schemas.begin");
  // If present() synchronously runs the effect, take() returns null and the
  // normal path runs exactly once. If the warm read failed, use the normal
  // path rather than poisoning initialization with a speculative failure.
  const earlyRequest = request.initialSchemaPrefetch?.take();
  const earlySchemas = earlyRequest ? await earlyRequest : null;
  requireActive();
  let runtimeSchemas = earlySchemas ?? await Rime.listSchemas();
  trace?.mark("rime.schemas.end");
  requireActive();
  const { chineseLayout, preferredSchemaId } = request;

  if (preferredSchemaId && !runtimeSchemas.some((item: any) => item?.id === preferredSchemaId)) {
    trace?.mark("rime.installedScan.begin");
    const installed = await listInstalledRimeSchemes();
    trace?.mark("rime.installedScan.end");
    requireActive();
    if (installed.some((item) => item.id === preferredSchemaId) && typeof Rime.deploy === "function") {
      trace?.mark("rime.deploy.begin");
      await Rime.deploy();
      trace?.mark("rime.deploy.end");
      requireActive();
      trace?.mark("rime.schemasAfterDeploy.begin");
      runtimeSchemas = await Rime.listSchemas();
      trace?.mark("rime.schemasAfterDeploy.end");
      requireActive();
    }
  }

  if (chineseLayout === "t9") {
    trace?.mark("t9.bridge.begin");
    const bridge = await prepareT9BridgeRuntime(trace);
    trace?.mark("t9.bridge.end");
    requireActive();
    if (!bridge.ready) throw new Error("wanxiang_t9 九键输入桥安装或注册失败");
    if (bridge.changed) {
      trace?.mark("t9.schemasAfterBridge.begin");
      runtimeSchemas = await Rime.listSchemas();
      trace?.mark("t9.schemasAfterBridge.end");
      requireActive();
    }
  }

  let correction: Awaited<ReturnType<typeof prepareCorrectionRuntime>> | undefined;
  if (chineseLayout === "qwerty") {
    // Typo correction is an enhancement: installation failure must never
    // block the keyboard, so this path is fail-open by design.
    trace?.mark("correction.bridge.begin");
    const qwertySchemaIds = listRuntimeSupportedRimeSchemes(runtimeSchemas)
      .filter((scheme) => scheme.layout === "qwerty")
      .map((scheme) => scheme.id);
    correction = await prepareCorrectionRuntime(qwertySchemaIds, trace);
    trace?.mark("correction.bridge.end");
    requireActive();
    if (correction.changed) {
      trace?.mark("correction.schemasAfterBridge.begin");
      runtimeSchemas = await Rime.listSchemas();
      trace?.mark("correction.schemasAfterBridge.end");
      requireActive();
    }
  }

  // Rime.listSchemas() is already the runtime-selectable source of truth.
  // Avoid rescanning and parsing every installed .schema.yaml on each keyboard mount.
  trace?.mark("rime.schemaFilter.begin");
  const schemes = listRuntimeSupportedRimeSchemes(runtimeSchemas);
  trace?.mark("rime.schemaFilter.end");
  requireActive();
  if (trace) {
    const deploying = Rime.isDeploying;
    if (typeof deploying === "boolean") {
      trace.mark(deploying
        ? "rime.deployStatus.beforeSession.busy"
        : "rime.deployStatus.beforeSession.idle");
    }
  }

  // Preserve the original rime.session.begin/end bracket for comparable reports.
  // The native constructor is opaque: time includes the JS-to-native bridge,
  // and cannot be subdivided into librime's internal operations here.
  trace?.mark("rime.session.begin");
  trace?.mark("rime.session.native.begin");
  const nativeSession = new Rime.Session();
  trace?.mark("rime.session.native.end");
  trace?.mark("rime.session.wrap.begin");
  const engine = new RimeEngine(nativeSession);
  trace?.mark("rime.session.wrap.end");
  trace?.mark("rime.session.end");

  try {
    requireActive();
    const targetScheme = resolveSchemaForChineseLayout(
      schemes,
      engine.currentSchemaId,
      chineseLayout,
      preferredSchemaId
    );
    if (!targetScheme) {
      const available = describeSchemes(schemes);
      throw new Error(
        chineseLayout === "t9"
          ? `未识别到可用的 wanxiang_t9${available ? `；已识别：${available}` : ""}`
          : `未识别到可用的 26 键 Rime 方案${available ? `；已识别：${available}` : ""}`
      );
    }

    trace?.mark("rime.schemaSelection.begin");
    if (engine.currentSchemaId !== targetScheme.id && !engine.selectSchema(targetScheme.id)) {
      throw new Error(`无法切换到 ${targetScheme.name} (${targetScheme.id})`);
    }
    if (engine.currentSchemaId !== targetScheme.id) {
      const actual = engine.currentSchemaId ?? "unknown";
      throw new Error(`Rime 方案切换失败：期望 ${targetScheme.id}，实际 ${actual}`);
    }
    if (chineseLayout === "qwerty" && targetScheme.id === "wanxiang_lite")
      engine.initializeLitePrediction(readLitePredictionMode());
    trace?.mark("rime.schemaSelection.end");
    // File stamps/deploy success are not evidence of a new process-global
    // Lua module. Confirm both real components after the final schema select.
    if (correction?.ready && correction.confirm) await correction.confirm(nativeSession, targetScheme.id);
    requireActive();
    if (chineseLayout === "t9") {
      trace?.mark("t9.probe.begin");
      engine.enforceWanxiangT9RuntimeContract();
      if (!engine.probeT9Bridge()) {
        throw new Error("wanxiang_t9 九键输入桥未进入 Rime processor 链");
      }
      trace?.mark("t9.probe.end");
    }

    requireActive();
    trace?.mark("rime.runtimeReady");
    return engine;
  } catch (error) {
    engine.close();
    throw error;
  }
}

export function prepareKeyboardRimeRuntime(request: RimeRuntimeRequest): Promise<RimeEngine> {
  return buildRuntime(request);
}
