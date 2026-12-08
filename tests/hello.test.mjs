import test from "node:test";
import assert from "node:assert/strict";
import { greet } from "../examples/hello.mjs";

test("greet returns a greeting and preserves non-empty strings", () => {
  for (const [name, expected] of [
    ["World", "Hello, World!"],
    ["栖站", "Hello, 栖站!"],
    ["a", "Hello, a!"],
    ["Alice Bob", "Hello, Alice Bob!"],
    [" Alice ", "Hello,  Alice !"],
    [" ", "Hello,  !"],
  ]) {
    assert.equal(greet(name), expected);
  }
});

test("greet rejects an empty string", () => {
  assert.throws(() => greet(""), TypeError);
});

test("greet rejects missing and non-string inputs", () => {
  assert.throws(() => greet(), TypeError);
  for (const value of [
    undefined,
    null,
    0,
    42,
    NaN,
    true,
    false,
    {},
    new String("World"),
    [],
    ["World"],
    Symbol("World"),
    () => "World",
  ]) {
    assert.throws(() => greet(value), TypeError);
  }
});
