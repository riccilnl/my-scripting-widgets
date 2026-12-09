import { Entity, Snapshot, Action, isEntity, unavailable, actions } from "./api";
import { controlActive } from "./dashboard";
export function confirmedQuickState(after: Entity, service: string) {
  switch (service) {
    case "turn_on":
      return controlActive(after);
    case "turn_off":
      return after.state === "off";
    case "media_play":
      return after.state === "playing";
    case "media_pause":
      return after.state === "paused";
    default:
      return false;
  }
}
export async function executeQuick(
  s: Snapshot,
  e: Entity,
  a: Action,
  read: () => Promise<unknown>,
  write: (current: Entity, service: string) => Promise<unknown>,
) {
  const current = await read();
  if (
    !isEntity(current) ||
    current.entity_id !== e.entity_id ||
    !actions(s, current).some((x) => x.service === a.service && !x.confirm && !x.data)
  )
    throw Error("设备状态变化，请重新操作");
  await write(current, a.service);
  const after = await read();
  if (!isEntity(after) || after.entity_id !== e.entity_id || unavailable(after))
    throw Error("状态回读异常");
  if (!confirmedQuickState(after, a.service)) throw Error("服务已发送，但设备状态尚未确认");
  return after;
}
