import {preferences,currentPreset} from "./preferences";
import {Profile,Snapshot,Entity,domain,visible,name,unavailable,registryFor,stateFor} from "./api";
export type Class="main"|"sensor"|"advanced"|"internal";
export type Classification={kind:Class;reason:string};
export type DisplayPrefs=Record<string,"show"|"hide">;
const main=(reason:string):Classification=>({kind:"main",reason}),sensor=(reason:string):Classification=>({kind:"sensor",reason}),advanced=(reason:string):Classification=>({kind:"advanced",reason}),internal=(reason:string):Classification=>({kind:"internal",reason});
export function classify(s:Snapshot,e:Entity):Classification{
 const r=registryFor(s,e.entity_id),d=domain(e),id=e.entity_id,platform=r?.platform||"",dc=e.attributes?.device_class||r?.device_class||"";
 if(platform==="midea_auto_cloud"){
  if(r?.entity_category==="config")return advanced("美的设备配置");
  if(dc==="connectivity"||/_(yun_xing_zhuang_tai|gong_zuo_jie_duan|sheng_yu_shi_jian|xi_di_jie_duan|cuo_wu_dai_ma|men_zhuang_tai|xi_yi_ji_men_zhuang_tai|xi_yi_ye_cun_liang|tong_nei_shui_wen_zhuang_tai|jin_ri_yong_shui_liang|jin_ri_hao_dian_liang)$/.test(id))return sensor("美的设备运行状态");
  if(d==="switch"&&/_(dian_yuan|qi_ting)$/.test(id)||d==="select"&&/_(cheng_xu|zhuan_su|wen_du|gong_zuo_zhuang_tai|mi_chong_lei_xing)$/.test(id)||d==="select"&&/dian_fan_bao_yun_xing_mo_shi$/.test(id)||d==="lock")return main("美的设备常用控制");
  return advanced("美的设备其他参数");
 }
 if(r?.entity_category==="diagnostic"&&!(["sensor","binary_sensor"].includes(d)&&(["battery","smoke","carbon_monoxide","gas","moisture","safety","problem"].includes(dc)||/overheat_alarm|low_battery/.test(id))))return advanced("HA 诊断实体");
 if(r?.entity_category==="config")return advanced("HA 配置实体");
 if(["conversation","ai_task","tts","stt","notify","event","zone","sun","automation","script","todo","person","device_tracker"].includes(d))return internal("系统、事件或独立管理功能");
 if(platform==="backup"||id.startsWith("sensor.backup_"))return internal("备份管理状态");
 if(d==="weather")return id==="weather.wo_de_jia"&&(()=>{const x=stateFor(s,"weather.colorweather");return !!x&&visible(s,x)&&!unavailable(x);})()?advanced("备用天气来源"):sensor("天气");
 if(d==="sensor"&&platform==="colorfulclouds")return /_(wen_du|shi_du|gan_jue_wen_du|yu_liang)$/.test(id)||["temperature","humidity","precipitation","precipitation_intensity"].includes(dc)?sensor("常用天气指标"):advanced("详细气象指标");
 if(d==="sensor"||d==="binary_sensor"){
  if(/overheat_alarm|low_battery/.test(id))return sensor("安全告警");
  if(/audio_id|platform_id|hard_ver|black_led_valid|flexswitch_status|rocker_state|playing_state|state_playing/.test(id))return advanced("设备内部状态或能力检测");
  if(["temperature","humidity","battery","illuminance","power","energy","water","gas","moisture","motion","occupancy","door","window","opening","smoke","carbon_monoxide","gas","problem","safety","aqi","pm25","pm10","carbon_dioxide","volatile_organic_compounds"].includes(dc))return sensor("常用环境、电量、能耗或安全数据");
  return advanced("详细传感器指标");
 }
 if(platform==="xiaomi_home"&&d==="switch"){
  if(/_on_p_2_1$/.test(id))return main("设备主开关");
  if(/_guard_mode_|_alarm_|_night_light_switch_|_mute_/.test(id))return advanced("设备专用辅助控制");
  if(currentPreset().auxPrefixes.some(prefix=>id.includes(prefix))||/_toggle_p_\d+_\d+$/.test(id)||/(?:default_power_on_state|inching|flex_switch|save_state|long_press|double_click|delay_off|brightness_add|brightness_dec|colortemperature_add|colortemperature_dec)/.test(id))return advanced("设备模式、参数或重复快捷指令");return main("其他米家开关（保守保留）");
 }
 if(d==="media_player"&&platform==="music_assistant"&&currentPreset().hiddenMedia.includes(id))return advanced("电视的 Music Assistant 附加播放入口");
 if(["light","switch","climate","fan","cover","media_player","vacuum","lock","alarm_control_panel","humidifier","water_heater","input_boolean","scene","camera"].includes(d))return main("主要设备或场景");
 if(["button","input_button","number","input_number","select","input_select","text","input_text","update"].includes(d))return advanced("设备辅助操作或配置参数");
 return advanced("其他实体");
}
function validPrefs(v:any):DisplayPrefs{if(!v||typeof v!=="object"||Array.isArray(v))return {};return Object.fromEntries(Object.entries(v).filter(([k,x])=>/^[a-z0-9_]+\.[a-z0-9_]+$/.test(k)&&(x==="show"||x==="hide"))) as DisplayPrefs;}
export function displayPrefs(p:Profile):DisplayPrefs{try{return preferences.read(p.base).display;}catch{return {};}}
export function saveDisplayPrefs(p:Profile,prefs:DisplayPrefs){preferences.patch(p.base,{display:validPrefs(prefs)});}
export function daily(s:Snapshot,e:Entity,prefs:DisplayPrefs={},stars:string[]=[]){if(!visible(s,e)||prefs[e.entity_id]==="hide")return false;if(prefs[e.entity_id]==="show"||stars.includes(e.entity_id))return true;return ["main","sensor"].includes(classify(s,e).kind);}
export function dashboardDaily(s:Snapshot,e:Entity,prefs:DisplayPrefs={},stars:string[]=[]){return daily(s,e,prefs,stars);}
export function displayTests(){const e=(id:string,dc=""):Entity=>({entity_id:id,state:"off",attributes:{device_class:dc}}),sw=e("switch.giot_test_on_p_2_1"),aux=e("switch.fixture_toggle_p_5_1"),temp=e("sensor.room","temperature"),backup=e("sensor.backup_next"),light=e("light.test"),offline={...light,state:"unavailable"},weather=e("weather.wo_de_jia"),alt=e("weather.colorweather");const s:any={registry:[{entity_id:sw.entity_id,platform:"xiaomi_home"},{entity_id:aux.entity_id,platform:"xiaomi_home"},{entity_id:light.entity_id,entity_category:"config"}],states:[sw,aux,temp,backup,light,weather,alt],devices:[]};const ordinary={...s,registry:[]};return {mainSwitch:daily(s,sw),auxSwitch:!daily(s,aux),tempKept:daily(s,temp),backupHidden:!daily(s,backup),configHidden:!daily(s,light),offlineMainKept:daily(ordinary,offline),alternateWeatherHidden:!daily(s,weather)&&daily(s,alt),fallbackWeather:daily({...s,states:[weather,{...alt,state:"unavailable"}]},weather),hiddenPrimaryWeather:daily({...s,registry:[{entity_id:alt.entity_id,hidden_by:"user"}]},weather),diagnosticBattery:daily({...s,registry:[{entity_id:"sensor.bat",entity_category:"diagnostic"}]},e("sensor.bat","battery")),favoriteRestore:daily(s,aux,{},[aux.entity_id]),manualHideWins:!daily(s,aux,{[aux.entity_id]:"hide"},[aux.entity_id]),manualShow:daily(s,aux,{[aux.entity_id]:"show"}),newSwitchKept:daily({...s,registry:[{entity_id:"switch.future",platform:"xiaomi_home"}]},e("switch.future")),haHiddenWins:!daily({...s,registry:[{entity_id:aux.entity_id,hidden_by:"user"}]},aux,{[aux.entity_id]:"show"})};}

export function setDisplayChoice(p:Profile,id:string,choice:"auto"|"show"|"hide"){if(!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id))throw Error("实体 ID 无效");const prefs=displayPrefs(p);if(choice==="auto")delete prefs[id];else prefs[id]=choice;saveDisplayPrefs(p,prefs);return prefs;}
