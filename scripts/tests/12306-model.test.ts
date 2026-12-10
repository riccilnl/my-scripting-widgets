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
