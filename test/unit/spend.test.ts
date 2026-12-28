import { test } from "node:test";
import assert from "node:assert/strict";
import { addSpend, spentMoney, spentToday, toMicros, utcDay } from "../../src/shared/spend.ts";

// 2027-01-15 08:00 UTC
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

test("a price in millionths of a dollar, cut and never guessed", () => {
  assert.equal(toMicros("0.0012"), 1_200);
  assert.equal(toMicros("0.00088"), 880);
  assert.equal(toMicros("12"), 12_000_000);
  assert.equal(toMicros("12.5"), 12_500_000);
  assert.equal(toMicros("0.0000019"), 1);
  assert.equal(toMicros("abc"), 0);
  assert.equal(toMicros("-1"), 0);
  assert.equal(toMicros(""), 0);
  assert.equal(toMicros(null), 0);
});

test("the day is the API's: UTC", () => {
  assert.equal(utcDay(NOW), "2027-01-15");
  assert.equal(utcDay(NOW + 15 * HOUR + 59 * 60_000), "2027-01-15");
  assert.equal(utcDay(NOW + 16 * HOUR), "2027-01-16");
});

test("what a key spent today: each solve's price is added", () => {
  const one = addSpend(undefined, "key_1", "0.00088", NOW);
  assert.deepEqual(one, { day: "2027-01-15", key: "key_1", micros: 880 });
  const two = addSpend(one, "key_1", "0.00256", NOW + HOUR);
  assert.deepEqual(two, { day: "2027-01-15", key: "key_1", micros: 3_440 });
  // A solve that failed has no price.
  assert.deepEqual(addSpend(two, "key_1", null, NOW + HOUR), two);
  assert.equal(spentToday(two, "key_1", NOW + 2 * HOUR), 3_440);
});

test("a new day or another key starts from nothing", () => {
  const today = { day: "2027-01-15", key: "key_1", micros: 3_440 };
  assert.deepEqual(addSpend(today, "key_1", "0.001", NOW + 16 * HOUR), { day: "2027-01-16", key: "key_1", micros: 1_000 });
  assert.deepEqual(addSpend(today, "key_2", "0.001", NOW), { day: "2027-01-15", key: "key_2", micros: 1_000 });
  assert.equal(spentToday(today, "key_1", NOW + 16 * HOUR), 0);
  assert.equal(spentToday(today, "key_2", NOW), 0);
});

test("what is kept in the profile is checked before it is trusted", () => {
  for (const stored of [null, "x", 5, [], {}, { day: "2027-01-15", key: "key_1", micros: -4 }, { day: "2027-01-15", key: "key_1", micros: 1.5 }, { day: 5, key: "key_1", micros: 1 }]) {
    assert.equal(spentToday(stored, "key_1", NOW), 0, JSON.stringify(stored));
    assert.deepEqual(addSpend(stored, "key_1", "0.001", NOW), { day: "2027-01-15", key: "key_1", micros: 1_000 }, JSON.stringify(stored));
  }
});

test("the sum as money: cents from ten cents up, two telling digits below", () => {
  assert.equal(spentMoney(0), "$0.00");
  assert.equal(spentMoney(4_100), "$0.0041");
  assert.equal(spentMoney(4_160), "$0.0042");
  assert.equal(spentMoney(880), "$0.00088");
  assert.equal(spentMoney(66), "$0.000066");
  assert.equal(spentMoney(7), "$0.000007");
  assert.equal(spentMoney(10_000), "$0.01");
  assert.equal(spentMoney(12_400), "$0.012");
  assert.equal(spentMoney(99_600), "$0.10");
  assert.equal(spentMoney(123_456), "$0.12");
  assert.equal(spentMoney(1_253_000), "$1.25");
  assert.equal(spentMoney(12_000_000), "$12.00");
  assert.equal(spentMoney(1_999_999), "$2.00");
});
