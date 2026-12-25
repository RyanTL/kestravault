import { test } from "node:test";
import assert from "node:assert/strict";
import { isSwitchLink, linkInArgs, linkedServer } from "./links.js";

test("reads the server from a connect link", () => {
  const link = `kestravault-pages://connect?server=${encodeURIComponent("https://notes.tail1234.ts.net/p/abc")}`;
  assert.equal(linkedServer(link), "https://notes.tail1234.ts.net");
  assert.equal(linkedServer("kestravault-pages://connect?server=http%3A%2F%2F192.168.1.10%3A3000"), "http://192.168.1.10:3000");
});

test("ignores other links and servers that aren't http(s)", () => {
  assert.equal(linkedServer("kestravault-pages://other?server=https%3A%2F%2Fa.b"), null);
  assert.equal(linkedServer("kestravault-pages://connect"), null);
  assert.equal(linkedServer("kestravault-pages://connect?server=file%3A%2F%2F%2Fetc%2Fpasswd"), null);
  assert.equal(linkedServer("kestravault-pages://connect?server=javascript%3Aalert(1)"), null);
  assert.equal(linkedServer("https://connect?server=https%3A%2F%2Fa.b"), null);
  assert.equal(linkedServer("not a url"), null);
});

test("finds the link among command-line arguments", () => {
  assert.equal(linkInArgs(["/app", "--flag", "kestravault-pages://connect?server=x"]), "kestravault-pages://connect?server=x");
  assert.equal(linkInArgs(["/app"]), null);
});

test("recognises the switch-workspace link", () => {
  assert.equal(isSwitchLink("kestravault-pages://switch"), true);
  assert.equal(isSwitchLink("kestravault-pages://connect?server=https%3A%2F%2Fa.b"), false);
  assert.equal(isSwitchLink("https://switch"), false);
});
