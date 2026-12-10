import assert from "node:assert/strict"
import { todayChina, shiftDate, pickerDate, pickerDay, seatStatus, hasSeat, arrivalDay, combineTransfers, matches } from "../12306余票/model"
import type { Train } from "../12306余票/api"
const train = (overrides: Partial<Train> = {}): Train => ({
  trainNo: "a", startCode: "AAA", endCode: "BBB", code: "G1", from: "广州南", to: "深圳北",
  depart: "08:00", arrive: "09:00", duration: "01:00", seats: [{ name: "二等座", count: "有" }], ...overrides
})
assert.equal(todayChina(Date.parse("2026-12-10T16:01:00Z")), "2026-12-11")
assert.equal(shiftDate("2026-12-31", 1), "2027-01-01")
assert.equal(pickerDay(pickerDate("2026-12-10")), "2026-12-10")
for (const value of ["候补", "无", "0", "--", "*", "未知"]) assert.notEqual(seatStatus(value), "available")
assert.equal(seatStatus("有"), "available")
assert.equal(seatStatus("3"), "available")
assert.equal(hasSeat(train({ seats: [{ name: "硬卧", count: "2" }] })), true)
assert.equal(hasSeat(train({ seats: [{ name: "硬座", count: "候补" }] })), false)
assert.equal(matches(train({ code: "K12" }), "普速"), true)
assert.equal(arrivalDay(train()), 0)
assert.equal(arrivalDay(train({ depart: "23:00", arrive: "01:00", duration: "02:00" })), 1)
assert.equal(arrivalDay(train({ duration: "bad" })), null)
const next = train({ trainNo: "b", from: "深圳北", to: "香港西九龙", depart: "09:30", arrive: "10:00", duration: "00:30" })
assert.equal(combineTransfers([train()], [next]).length, 1)
assert.equal(combineTransfers([train()], [{ ...next, depart: "09:29", arrive: "09:59" }]).length, 0)
assert.equal(combineTransfers([train()], [{ ...next, from: "深圳" }]).length, 0)
assert.equal(combineTransfers([train()], [{ ...next, trainNo: "a" }]).length, 0)
assert.equal(combineTransfers([train({ depart: "23:00", arrive: "01:00", duration: "02:00" })], [next]).length, 0)
assert.equal(combineTransfers([train()], [{ ...next, arrive: "09:30", duration: "24:00" }]).length, 0)
console.log("12306 model regression checks passed")

import { parseStationDirectory, resolvePlace, parseTransferPath, parseTransferPage, parseJourney, sortJourneys } from "../12306余票/interline"
const stations = parseStationDirectory("@gz|广州|GZQ|guangzhou|gz|1|020|广州||@gzn|广州南|IZQ|guangzhounan|gzn|2|020|广州||@cq|重庆|CQW|chongqing|cq|3|023|重庆||@cqb|重庆北|CUW|chongqingbei|cqb|4|023|重庆||@gy|贵阳|GIW|guiyang|gy|5|0851|贵阳||@gyb|贵阳北|KQW|guiyangbei|gyb|6|0851|贵阳||")
const gz=resolvePlace(stations,"广州"), cq=resolvePlace(stations,"重庆"), gy=resolvePlace(stations,"贵阳")
assert.deepEqual(gz.codes,["GZQ","IZQ"])
assert.deepEqual(resolvePlace(stations,"广州南站").codes,["IZQ"])
assert.equal(parseTransferPath("var lc_search_url = '/lcquery/queryU';"),"/lcquery/queryU")
assert.throws(()=>parseTransferPath("var lc_search_url='https://other.invalid/query';"))
const leg = (train_no: string, station_train_code: string, from_station_name: string, to_station_name: string, from_station_telecode: string, to_station_telecode: string, start_time: string, arrive_time: string, lishi: string) =>
  ({train_no,station_train_code,from_station_name,to_station_name,from_station_telecode,to_station_telecode,start_time,arrive_time,lishi,ze_num:"有",zy_num:"候补"})
const raw = {train_date:"2026-12-10",middle_date:"2026-12-11",arrive_date:"2026-12-11",wait_time_minutes:45,all_lishi_minutes:285,same_train:"N",
  fullList:[leg("a","G1","广州南","贵阳北","IZQ","KQW","22:00","00:00","02:00"),leg("b","D2","贵阳","重庆北","GIW","CUW","00:45","02:45","02:00")]}
const j=parseJourney(raw,"2026-12-10",gz,cq,gy)
assert.ok(j);assert.equal(j.transferKind,"differentStation");assert.equal(j.secondDate,"2026-12-11");assert.equal(j.totalMinutes,285)
assert.equal(parseJourney({...raw,middle_date:"2026-12-10"},"2026-12-10",gz,cq),null)
assert.equal(parseJourney(raw,"2026-12-10",resolvePlace(stations,"广州南"),resolvePlace(stations,"重庆"),resolvePlace(stations,"贵阳北")),null)
assert.equal(parseJourney({...raw,all_lishi_minutes:280},"2026-12-10",gz,cq),null)
assert.equal(parseTransferPage({data:{middleList:[raw],can_query:"Y",result_index:2}},"2026-12-10",gz,cq).next,"2")
assert.equal(parseTransferPage({data:{middleList:[],can_query:"N"}},"2026-12-10",gz,cq).journeys.length,0)
assert.throws(()=>parseTransferPage({data:"错误"},"2026-12-10",gz,cq))
assert.equal(sortJourneys([j,{...j,totalMinutes:200}],"总历时")[0].totalMinutes,200)
assert.equal(matches(j.second,"高铁动车"),true)
console.log("12306 automatic transfer regression checks passed")
