import { Entity } from "../api";
import { daily } from "../visibility";

export function displayTests() {
  const e = (id: string, dc = ""): Entity => ({
      entity_id: id,
      state: "off",
      attributes: { device_class: dc },
    }),
    sw = e("switch.giot_test_on_p_2_1"),
    aux = e("switch.fixture_toggle_p_5_1"),
    temp = e("sensor.room", "temperature"),
    backup = e("sensor.backup_next"),
    light = e("light.test"),
    offline = { ...light, state: "unavailable" },
    weather = e("weather.wo_de_jia"),
    alt = e("weather.colorweather");
  const s: any = {
    registry: [
      { entity_id: sw.entity_id, platform: "xiaomi_home" },
      { entity_id: aux.entity_id, platform: "xiaomi_home" },
      { entity_id: light.entity_id, entity_category: "config" },
    ],
    states: [sw, aux, temp, backup, light, weather, alt],
    devices: [],
  };
  const ordinary = { ...s, registry: [] };
  return {
    mainSwitch: daily(s, sw),
    auxSwitch: !daily(s, aux),
    tempKept: daily(s, temp),
    backupHidden: !daily(s, backup),
    configHidden: !daily(s, light),
    offlineMainKept: daily(ordinary, offline),
    alternateWeatherHidden: !daily(s, weather) && daily(s, alt),
    fallbackWeather: daily({ ...s, states: [weather, { ...alt, state: "unavailable" }] }, weather),
    hiddenPrimaryWeather: daily(
      { ...s, registry: [{ entity_id: alt.entity_id, hidden_by: "user" }] },
      weather,
    ),
    diagnosticBattery: daily(
      { ...s, registry: [{ entity_id: "sensor.bat", entity_category: "diagnostic" }] },
      e("sensor.bat", "battery"),
    ),
    favoriteRestore: daily(s, aux, {}, [aux.entity_id]),
    manualHideWins: !daily(s, aux, { [aux.entity_id]: "hide" }, [aux.entity_id]),
    manualShow: daily(s, aux, { [aux.entity_id]: "show" }),
    newSwitchKept: daily(
      { ...s, registry: [{ entity_id: "switch.future", platform: "xiaomi_home" }] },
      e("switch.future"),
    ),
    haHiddenWins: !daily(
      { ...s, registry: [{ entity_id: aux.entity_id, hidden_by: "user" }] },
      aux,
      { [aux.entity_id]: "show" },
    ),
  };
}
