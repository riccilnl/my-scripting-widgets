import { handleGbdBackground } from "./gbd200-background"
import { handleGbdProbe } from "./gbd200-probe"

// Serial only within the current native JS context; restoration state lives in checkpoint.
let eventTail:Promise<void>=Promise.resolve()
const nativeBackground=(globalThis as any).BluetoothBackground
nativeBackground.handleEvents((event:any,context:any)=>{
  const work=eventTail.then(async()=>{if(!await handleGbdProbe(event,context))await handleGbdBackground(event,context,bytes=>Data.fromIntArray(bytes))})
  eventTail=work.then(()=>{},()=>{})
  return work
})
