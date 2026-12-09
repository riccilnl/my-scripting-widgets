import { translatedValue } from "../locale";

export function localeTests() {
  return {
    localeProgram: translatedValue("midea_auto_cloud", "program", "select", "cotton") === "棉麻",
    localeStage: translatedValue("midea_auto_cloud", "db_wash_progress", "sensor", "1") === "脱水",
    localeScopedNumeric:
      translatedValue("midea_auto_cloud", "remain_time", "sensor", "1") === undefined,
    localeDetergent:
      translatedValue("midea_auto_cloud", "detergent_lack", "binary_sensor", "on") === "不足",
    localeTemp: translatedValue("midea_auto_cloud", "temperature", "select", "95c") === "95℃",
    localeRinse: translatedValue("midea_auto_cloud", "soak_count", "select", "2_times") === "2 次",
    localeUnknown:
      translatedValue("midea_auto_cloud", "program", "select", "unknown") === undefined,
    localeOtherPlatform: translatedValue("other", "program", "select", "cotton") === undefined,
    localeChinesePreserved:
      translatedValue("midea_auto_cloud", "mode", "select", "精华饭") === undefined,
  };
}
