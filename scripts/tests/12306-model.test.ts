import assert from "node:assert/strict"
import { todayChina, shiftDate, pickerDate, pickerDay, seatStatus, hasSeat, arrivalDay, matches } from "../12306余票/model"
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

import { decodeSeats, trainFeatures, saleTime, minimumFare, stationMatches, parseTrainSearch, parseRoute } from "../12306余票/details"
const priced=decodeSeats({ze:"有",zy:"无",yw:"2"},"O012340001M023450000","O0080")
assert.equal(priced.find(x=>x.name==="二等座")?.price,123.4)
assert.equal(priced.find(x=>x.name==="二等座")?.discount,8)
assert.equal(priced.find(x=>x.name==="硬卧")?.count,"2")
assert.equal(decodeSeats({ze:"有"},"invalid","")[0].price,undefined)
assert.equal(minimumFare(train({seats:priced})),123.4)
assert.equal(hasSeat(train({canBuy:false,seats:priced})),false)
assert.deepEqual(trainFeatures("5#1#Q"),["智能动车组","复兴号","静音车厢"])
assert.equal(saleTime("0830"),"08:30")
assert.equal(saleTime("2500"),undefined)
assert.equal(stationMatches(stations,"guangzhounan")[0].name,"广州南")
assert.equal(stationMatches(stations,"gzn")[0].name,"广州南")
assert.equal(parseTrainSearch({data:[{train_no:"abc",station_train_code:"G123",from_station:"广州",to_station:"重庆"}]},"G123")[0].no,"abc")
assert.throws(()=>parseTrainSearch({data:null},"G123"))
assert.equal(parseRoute({data:{data:[{station_name:"重庆北",arrive_time:"02:00",arrive_day_diff:"1"}]}})[0].dayOffset,1)
assert.throws(()=>parseRoute({data:null}))
console.log("12306 fare, station and timetable regression checks passed")

assert.deepEqual(resolvePlace(stations,"广州站").codes,["GZQ"])
assert.deepEqual(resolvePlace(stations,"IZQ").codes,["IZQ"])

import { parseSaleRows, parseCityStations, checkChallenge, parseGate, parseDelay, mergeFallbackPrices, transferSuggestions } from "../12306余票/services"
const cityRows=parseCityStations({status:true,data:["GZQ,广州","IZQ,广州南","bad"]})
assert.equal(cityRows.length,2)
assert.equal(parseSaleRows({status:true,data:[{station_telecode:"IZQ",start_date:"20200101",stop_date:"20991231",sale_time:"1000"}]},cityRows,"2026-12-10")[1].time,"10:00")
assert.equal(parseSaleRows({status:true,data:[]},cityRows,"2026-12-10")[1].time,undefined)
assert.throws(()=>checkChallenge({status:true,data:{ifOpenNewXXCXSlide:"Y"}}))
checkChallenge({status:true,data:{ifOpenNewXXCXSlide:"N"}})
assert.equal(parseGate({status:true,data:{result:"Y",trainPlatform:""}}).status,"unavailable")
assert.equal(parseGate({status:true,data:{result:"Y",trainPlatform:"A12"}}).text,"A12")
assert.equal(parseDelay({status:true,data:{flag:false,message:"查询失败！"}}).status,"unavailable")
assert.equal(parseDelay({status:true,data:{flag:true,data:"正点"}}).text,"正点")
assert.equal(mergeFallbackPrices(train({seats:[{name:"硬卧",count:"有"}]}),{status:true,data:{A3:"¥67.5"}})[0].price,67.5)
assert.equal(mergeFallbackPrices(train({seats:[{name:"硬卧",count:"有"}]}),{status:true,data:{A3:"675"}})[0].price,undefined)
assert.deepEqual(transferSuggestions(["GIW#贵阳","GIW#贵阳","CSQ#长沙",null]),[{code:"GIW",name:"贵阳"},{code:"CSQ",name:"长沙"}])
assert.equal(saleTime("202611271145"),"11:45")
console.log("12306 service regression checks passed")

import { saleDateTime, cityMatches } from "../12306余票/details"
// Values retained from the live 12306 response, 2026-12-11 Guangzhou -> Chongqing.
const observed=decodeSeats({swz:"8",zy:"15",ze:"有",wz:"无"},"9148000008M077700015O050800021O050803030","90077M0085O0089W0089")
assert.equal(observed.find(s=>s.name==="二等座")?.price,508)
assert.equal(observed.find(s=>s.name==="二等座")?.discount,8.9)
assert.equal(observed.find(s=>s.name==="一等座")?.discount,8.5)
assert.equal(saleDateTime("202611271015"),"2026-11-27 10:15")
assert.equal(saleDateTime("202602301015"),undefined)
assert.deepEqual(cityMatches(stations,"广州"),["广州"])
assert.deepEqual(cityMatches(stations,"广州南"),[])
const observedSuggestions=transferSuggestions(["CSQ#长沙","ZAZ#钟山西","SWZ#三江南","KEW#贵阳东","FAQ#怀集","CWQ#长沙南","KQW#贵阳北","KAQ#怀化南","CXW#重庆西","FOQ#佛山西","KJW#都匀东","FCQ#肇庆东","HXZ#贺州","GEZ#桂林西","FVW#龙洞堡","GBA#广州白云","IZQ#广州南","ZYE#遵义","YCZ#阳朔"])
assert.equal(observedSuggestions.length,19)
assert.deepEqual(observedSuggestions[0],{code:"CSQ",name:"长沙"})
assert.equal(resolvePlace(stations,observedSuggestions[6].code).name,"贵阳北")
console.log("12306 observed response regression checks passed")
