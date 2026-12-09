import {
  applyMetadata,
  Entity,
  Profile,
  freshControlSnapshot,
  registryFor,
  areaID,
  stateFor,
  actions,
  stateText,
  ranges,
  normalize,
  rangePayload,
  homeVisible,
  wsCommands,
  patchRegistry,
  isEntity,
} from "../api";

export function metadataTests() {
  const prev: any = {
      states: [{ entity_id: "light.a", state: "off", attributes: {} }],
      services: {},
      config: {},
      areas: [{ area_id: "room" }],
      devices: [{ id: "d" }],
      registry: [{ entity_id: "light.a", device_id: "d" }],
      registryError: "",
    },
    bad = { ...prev, areas: [], devices: [], registry: [], registryError: "注册表失败" },
    degraded = applyMetadata(prev, bad),
    changed = applyMetadata(degraded, { ...prev, areas: [{ area_id: "new" }] });
  return {
    metadataPreserveOnFailure:
      degraded.registry === prev.registry &&
      degraded.areas === prev.areas &&
      !!degraded.registryError,
    metadataStateIdentity: changed.states === prev.states,
    metadataRecovery: changed.areas[0].area_id === "new" && changed.registryError === "",
    metadataNoChange: applyMetadata(prev, { ...prev, registry: [...prev.registry] }) === prev,
  };
}

export async function indexedControlTests() {
  const e: Entity = {
      entity_id: "select.wash",
      state: "cotton",
      attributes: { options: ["cotton"] },
    },
    row = {
      entity_id: e.entity_id,
      platform: "midea_auto_cloud",
      device_id: "d",
      disabled_by: null,
      translation_key: "program",
    },
    s: any = {
      registry: [row],
      devices: [{ id: "d", area_id: "a" }],
      areas: [{ area_id: "a" }],
      states: [e],
      registryError: "",
      services: { select: { select_option: {} } },
    },
    p = { base: "http://test.invalid", token: "test" };
  let requests: any[] = [];
  const mock = async (_: Profile, c: any[]) => {
    requests.push(...c);
    return [{ ok: true, value: row }];
  };
  const result = await freshControlSnapshot(p, s, e, mock);
  let rejected = false;
  try {
    await freshControlSnapshot(p, s, e, async () => [
      { ok: true, value: { ...row, disabled_by: "user" } },
    ]);
  } catch {
    rejected = true;
  }
  let missing = false;
  try {
    await freshControlSnapshot(p, s, e, async () => [
      { ok: true, value: { entity_id: e.entity_id, platform: row.platform } },
    ]);
  } catch {
    missing = true;
  }
  let changed = false;
  try {
    await freshControlSnapshot(p, { ...s, registry: [] }, e, async () => [
      { ok: true, value: [row] },
    ]);
  } catch {
    changed = true;
  }
  return {
    indexedLookup:
      registryFor(s, e.entity_id) === row && areaID(s, e) === "a" && stateFor(s, e.entity_id) === e,
    indexedNewRegistry:
      registryFor({ ...s, registry: [{ ...row, device_id: "other" }] }, e.entity_id)?.device_id ===
      "other",
    preflightSingleEntity:
      requests.length === 1 &&
      requests[0].type === "config/entity_registry/get" &&
      registryFor(result, e.entity_id)?.platform === "midea_auto_cloud",
    preflightChangeRejected: rejected,
    preflightMissingField: missing,
    preflightUnexpectedRegistration: changed,
    localeRawAction:
      actions(s, e)[0]?.label === "棉麻" && actions(s, e)[0]?.data?.option === "cotton",
    localeState: stateText(e, s) === "棉麻",
  };
}

export function controlSafetyTests() {
  const e: Entity = { entity_id: "switch.a", state: "off", attributes: {} },
    s: any = {
      registry: [{ entity_id: e.entity_id, platform: "midea_auto_cloud" }],
      registryError: "",
      services: { switch: { turn_on: {}, turn_off: {} }, number: { set_value: {} } },
    },
    bad = { ...s, registry: [], registryError: "实体注册表不可用" },
    num: Entity = { entity_id: "number.a", state: "5", attributes: { min: 0, max: 10, step: 1 } };
  return {
    registryFailureBlocksSwitch: actions(bad, e).length === 0,
    registryFailureBlocksRange: ranges(bad, num).length === 0,
    registeredMideaConfirm: actions(s, e)[0]?.confirm === true,
    disabledControlBlocked:
      actions({ ...s, registry: [{ entity_id: e.entity_id, disabled_by: "user" }] }, e).length ===
      0,
    normalControlKept: actions({ ...s, registry: [] }, e)[0]?.confirm === false,
  };
}

export async function selftest() {
  const s: any = {
    services: {
      light: { turn_on: {}, turn_off: {} },
      sensor: {},
      media_player: { volume_set: {} },
      lock: { unlock: {} },
    },
    registry: [{ entity_id: "light.test", device_id: "d" }],
    devices: [{ id: "d", area_id: "room" }],
  };
  const e: any = {
    entity_id: "light.test",
    state: "off",
    attributes: { supported_color_modes: ["brightness"], brightness: 128 },
  };
  const checks: Record<string, boolean> = {
    area: areaID(s, e) === "room",
    action: actions(s, e)[0]?.service === "turn_on",
    brightness: ranges(s, e)[0]?.value === 50,
    offline: actions(s, { ...e, state: "unavailable" }).length === 0,
    readonly: actions(s, { ...e, entity_id: "sensor.test" }).length === 0,
    lockConfirm: actions(s, { ...e, entity_id: "lock.test", state: "locked" })[0]?.confirm === true,
    volume:
      ranges(s, {
        ...e,
        entity_id: "media_player.test",
        attributes: { supported_features: 4, volume_level: 0.5 },
      })[0]?.scale === 0.01,
  };
  try {
    normalize("https://user:pass@example.com");
    checks.url = false;
  } catch {
    checks.url = true;
  }
  const es = (d: string, state: string, attributes: any = {}) => ({
    entity_id: d + ".test",
    state,
    attributes,
  });
  const extended: any = {
    ...s,
    services: {
      ...s.services,
      button: { press: {} },
      climate: { turn_on: {}, turn_off: {}, set_hvac_mode: {} },
      fan: { set_percentage: {}, oscillate: {} },
      switch: { turn_on: {}, turn_off: {} },
    },
  };
  checks.unknownButton = actions(extended, es("button", "unknown"))[0]?.confirm === true;
  checks.offlineButton = actions(extended, es("button", "unavailable")).length === 0;
  checks.missingBrightness =
    ranges(s, es("light", "off", { supported_color_modes: ["brightness"] })).length === 0;
  checks.missingVolume =
    ranges(s, es("media_player", "on", { supported_features: 4, volume_level: null })).length === 0;
  checks.missingFan = ranges(extended, es("fan", "off", { supported_features: 1 })).length === 0;
  checks.unknownSwitch = actions(extended, es("switch", "unknown")).length === 0;
  checks.climateOn =
    actions(extended, es("climate", "off", { supported_features: 384 }))
      .map((x) => x.service)
      .join(",") === "turn_on";
  checks.climateOff =
    actions(extended, es("climate", "cool", { supported_features: 384 }))
      .map((x) => x.service)
      .join(",") === "turn_off";
  const vr = ranges(
    s,
    es("media_player", "playing", { supported_features: 4, volume_level: 0.5 }),
  )[0];
  checks.volumePayload = rangePayload(vr, 37).volume_level === 0.37;
  try {
    rangePayload(vr, 101);
    checks.rejectOutOfRange = false;
  } catch {
    checks.rejectOutOfRange = true;
  }
  try {
    rangePayload(vr, 12.5);
    checks.rejectWrongStep = false;
  } catch {
    checks.rejectWrongStep = true;
  }
  checks.homeFilter = !homeVisible(extended, es("button", "unknown"));
  const sent: any[] = [];
  let fake: any;
  const res = wsCommands(
    { base: "http://ha.local:8123", token: "test" },
    [{ type: "test1" }, { type: "test2" }],
    () => {
      fake = { send: (v: string) => sent.push(JSON.parse(v)), close: () => {} };
      return fake;
    },
  );
  fake.onmessage(JSON.stringify({ type: "auth_required" }));
  fake.onmessage(JSON.stringify({ type: "auth_ok" }));
  fake.onmessage(
    JSON.stringify({ type: "result", id: 2, success: false, error: { message: "denied" } }),
  );
  fake.onmessage(JSON.stringify({ type: "result", id: 1, success: true, result: [1] }));
  const r = await res;
  checks.ws = sent[0]?.type === "auth" && sent[2]?.id === 2 && r[0].value[0] === 1 && !r[1].ok;
  checks.registryPatch =
    patchRegistry(
      {
        ...s,
        registry: [
          { entity_id: "light.test", name: "A" },
          { entity_id: "light.other", name: "B" },
        ],
      },
      "entity",
      { entity_id: "light.test", name: "C" },
    ).registry[0].name === "C";
  checks.validEntity =
    isEntity(e) && !isEntity({ ...e, attributes: [] }) && !isEntity({ ...e, entity_id: "../bad" });
  checks.emptyNumber =
    ranges(
      { ...s, services: { number: { set_value: {} } } },
      es("number", "", { min: 0, max: 10, step: 1 }),
    ).length === 0;
  checks.climateFanGuard =
    actions(
      { ...s, services: { climate: { set_fan_mode: {} } } },
      es("climate", "cool", { fan_modes: ["auto"] }),
    ).length === 0;
  try {
    rangePayload({ ...vr, step: 0 }, 30);
    checks.invalidStep = false;
  } catch {
    checks.invalidStep = true;
  }
  return {
    passed: Object.values(checks).filter(Boolean).length,
    total: Object.keys(checks).length,
    checks,
  };
}
